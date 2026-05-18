import { defineConfig } from "nitro"

export const BACKEND_PORT: number = 3000
export const MCP_PORT: number = 3001

export default defineConfig({
  modules: ["workflow/nitro"],
  plugins: ["src/plugins/start-workflow-world.ts"],
  devServer: { port: BACKEND_PORT },
})
