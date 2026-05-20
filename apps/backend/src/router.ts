import { initTRPC } from "@trpc/server"
import { start } from "workflow/api"
import { z } from "zod"
import { echoWorkflow } from "./workflows.ts"

export type TRPCContext = Record<string, never>

const t = initTRPC.context<TRPCContext>().create()

export const appRouter = t.router({
  hello: t.procedure.query(() => {
    return { message: "hello from backend" }
  }),
  echo: t.procedure.input(z.object({ text: z.string() })).mutation(({ input }) => {
    return { text: input.text }
  }),
  startEchoWorkflow: t.procedure
    .input(z.object({ text: z.string() }))
    .mutation(async ({ input }) => {
      const run = await start(echoWorkflow, [input.text])
      return { runId: run.runId }
    }),
})

export type AppRouter = typeof appRouter
