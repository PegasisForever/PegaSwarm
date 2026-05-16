function readEnv(name: string, fallback?: string) {
  return process.env[name] ?? fallback
}

export const isProduction = readEnv("NODE_ENV", "development") === "production"
export const drinode = readEnv("DRINODE", "/dev/dri/renderD128")!
