/*
 * ================
 * Parser
 * ================
 */

interface Outbound {
  type: string
  tag: string
}

interface ShadowsocksNode {
  type: "shadowsocks"
  tag: string
  server: string
  server_port: number
  method: string
  password: string
  plugin: "obfs-local"
  plugin_opts: string
}

type SingboxNode = Outbound | ShadowsocksNode

const ssParser = (input: string) => {
  const decodeBase64 = (text: string) => {
    return Buffer.from(text, "base64").toString("utf8")
  }

  const toJson = (url: string) => {
    const decodeUrl = decodeURIComponent(url)
    const token = decodeUrl.match(/^ss:\/\/(?<token>.*)@/)?.groups?.token

    if (!token) {
      console.error(`Invalid token: ${url}`)
      Deno.exit(1)
    }

    const plainUrl = url.replace(
      /^ss:\/\/.*@/,
      `ss://${decodeBase64(token)}@`,
    )
    return new URL(plainUrl)
  }

  const decodeText = decodeBase64(input)
  const urls = decodeText.split("\r\n").filter(Boolean).map(toJson)

  return urls
}

const getSingNodes = (ssUrls: URL[]) => {
  const parseNode = (ssUrl: URL): ShadowsocksNode => {
    return {
      type: "shadowsocks",
      tag: decodeURIComponent(ssUrl.hash.substring(1)),
      server: ssUrl.hostname,
      server_port: +ssUrl.port,
      method: ssUrl.username,
      password: ssUrl.password,
      plugin: "obfs-local",
      plugin_opts: ssUrl.searchParams.get("plugin") ?? "",
    }
  }

  return ssUrls.map(parseNode)
}

/*
 * ================
 * Merge template
 * ================
 */
const createTemplate = (nodes: ShadowsocksNode[], pickCountry: Set<string>) => {
  const typeOrder: Record<string, number> = {
    selector: 0,
    urltest: 1,
  }
  const countryOrder = new Map([...pickCountry].map((c, i) => [c, i]))

  const createSelector = (
    tag: string,
    outbounds: ShadowsocksNode["tag"][],
    defaultNode: string,
    withAuto: boolean = false,
  ) => {
    return {
      type: "selector",
      tag,
      outbounds: withAuto ? [`${tag}-auto`, ...outbounds] : outbounds,
      default: defaultNode,
      interrupt_exist_connections: false,
    }
  }

  const createUrltest = (tag: string, outbounds: ShadowsocksNode["tag"][]) => {
    return {
      type: "urltest",
      tag: `${tag}-auto`,
      outbounds,
      url: "https://cp.cloudflare.com/generate_204",
      tolerance: 80,
      interrupt_exist_connections: false,
    }
  }

  const REST = "REST"
  const countryCode = (tag: string) => tag.match(/1x ([A-Z]{2})\b\s*$/)?.at(1)?.toLowerCase()

  const map = nodes.reduce((acc, n) => {
    const cc = countryCode(n.tag)
    if (cc && pickCountry.has(cc)) {
      const lst = acc.get(cc)
      if (lst) {
        lst.push(n)
      } else {
        acc.set(cc, [n])
      }
    } else {
      const lst = acc.get(REST)
      if (lst) {
        lst.push(n)
      } else {
        acc.set(REST, [n])
      }
    }

    return acc
  }, new Map<string, SingboxNode[]>())

  const mapKeys = map.keys().toArray()
  const proxySelector = createSelector("proxy", mapKeys, mapKeys[0])
  const gameSelector = createSelector("game", ["direct-out", ...mapKeys], "direct-out")
  const aiSelector = createSelector("ai", [...mapKeys, "direct-out"], mapKeys[0])

  return [proxySelector, gameSelector, aiSelector, {
    type: "direct",
    tag: "direct-out",
  }].concat(
    map.entries().flatMap(([t, n]) => [
      createSelector(t, n.map((n) => n.tag), n[0].tag, t !== REST),
      ...(t !== REST ? [createUrltest(t, n.map((n) => n.tag))] : []),
      ...n,
    ]).toArray().toSorted((l, r) => {
      // by type
      const wtl = typeOrder[l.type] ?? 9
      const wtr = typeOrder[r.type] ?? 9
      if (wtl !== wtr) { return wtl - wtr }

      // by pickCountry
      const cl = countryCode(l.tag)
      const cr = countryCode(r.tag)
      const wcl = cl ? countryOrder.get(cl) ?? 999 : 999
      const wcr = cr ? countryOrder.get(cr) ?? 999 : 999
      if (wcl !== wcr) { return wcl - wcr }

      // REST at the end of each scope
      const lIsRest = l.tag === REST
      const rIsRest = r.tag === REST
      if (lIsRest && !rIsRest) { return 1 }
      if (!lIsRest && rIsRest) { return -1 }

      // by tag
      return l.tag.localeCompare(r.tag, undefined, { numeric: true })
    }),
  )
}

/*
 * ================
 * Main Entry
 * ================
 */

const source = Deno.env.get("SUBSCRIBE") || Deno.args[0]
const target = Deno.args[1] || "sing-nodes.json"

if (!source) {
  console.error("Invalid source")
  Deno.exit(1)
}

console.info(`Parse from:\n\t${source}`)

let rawData: string = ""
if (source.includes("http")) {
  const response = await fetch(source)
  rawData = await response.text()
} else {
  rawData = await Deno.readTextFile(source)
}

const data = ssParser(rawData)
const singNodes = getSingNodes(data)
const template = createTemplate(singNodes, new Set(["jp", "hk", "us"]))

Deno.writeTextFile(target, JSON.stringify(template, null, 2))

console.info(`Save nodes to:\n\t${target}`)
