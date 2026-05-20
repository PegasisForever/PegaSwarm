import { defineConfig } from "nitro"
import { BACKEND_PORT } from "./src/config.ts"

export default defineConfig({
  devServer: { port: BACKEND_PORT },
})
