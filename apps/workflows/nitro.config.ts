import { defineConfig } from "nitro"
import { WORKFLOWS_PORT } from "./src/config.ts"

export default defineConfig({
  modules: ["workflow/nitro"],
  plugins: ["src/plugins/start-workflow-world.ts"],
  devServer: { port: WORKFLOWS_PORT },
})
