import { defineConfig } from "nitro"
import { BACKEND_PORT } from "./src/config.ts"

export default defineConfig({
  modules: ["workflow/nitro"],
  plugins: ["src/plugins/start-workflow-world.ts"],
  devServer: { port: BACKEND_PORT },
})
