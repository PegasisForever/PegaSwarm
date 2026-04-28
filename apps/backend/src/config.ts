import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

function readEnv(name: string, fallback?: string) {
  return process.env[name] ?? fallback
}

export const port = Number(readEnv("PORT", "3000"))
export const host = readEnv("HOST", "0.0.0.0")!
export const isProduction = readEnv("NODE_ENV", "development") === "production"
export const frontendDevServer = readEnv("FRONTEND_DEV_SERVER", "http://127.0.0.1:4100")!
export const drinode = readEnv("DRINODE", "/dev/dri/renderD128")!

const currentDir = dirname(fileURLToPath(import.meta.url))
export const frontendDist = readEnv("FRONTEND_DIST") ?? resolve(currentDir, "../../frontend/dist")
export const frontendIndexPath = resolve(frontendDist, "index.html")
