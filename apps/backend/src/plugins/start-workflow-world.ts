import { definePlugin } from "nitro"
import { getWorld } from "@workflow/core/runtime"

export default definePlugin(() => {
  void getWorld().start?.()
})
