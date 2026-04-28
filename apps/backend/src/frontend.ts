import { resolve } from "node:path"
import { isProduction, frontendDevServer, frontendDist, frontendIndexPath } from "./config"

function isSpaNavigationRequest(request: Request) {
  if (request.method === "HEAD") return true
  if (request.method !== "GET") return false
  const accept = request.headers.get("accept") ?? ""
  return accept === "" || accept.includes("text/html") || accept.includes("*/*")
}

function toFrontendUrl(request: Request) {
  const incomingUrl = new URL(request.url)
  return new URL(`${incomingUrl.pathname}${incomingUrl.search}`, frontendDevServer)
}

async function serveFrontendFile(request: Request) {
  const { pathname } = new URL(request.url)
  const relativePath = pathname === "/" ? "/index.html" : pathname
  const filePath = resolve(frontendDist, `.${relativePath}`)
  const isDirectAssetRequest = pathname !== "/" && (pathname.split("/").pop()?.includes(".") ?? false)

  if (!filePath.startsWith(frontendDist)) {
    return new Response("Not found", { status: 404 })
  }

  const file = Bun.file(filePath)

  if (await file.exists()) {
    return new Response(file)
  }

  if (isDirectAssetRequest || !isSpaNavigationRequest(request)) {
    return new Response("Not found", { status: 404 })
  }

  return new Response(Bun.file(frontendIndexPath))
}

export async function handleFrontend(request: Request) {
  const url = new URL(request.url)

  if (url.pathname.startsWith("/api/")) {
    return new Response("Not found", { status: 404 })
  }

  if (isProduction) {
    return serveFrontendFile(request)
  }

  return fetch(new Request(toFrontendUrl(request).toString(), request))
}
