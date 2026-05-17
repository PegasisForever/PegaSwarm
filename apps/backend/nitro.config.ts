import { defineConfig } from "nitro"

export default defineConfig({
  modules: ["workflow/nitro"],
  plugins: ["src/plugins/start-workflow-world.ts"],
})
