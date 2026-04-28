import { initTRPC } from "@trpc/server"
import { z } from "zod"

export type TRPCContext = Record<string, never>

const t = initTRPC.context<TRPCContext>().create()

export const appRouter = t.router({
  hello: t.procedure.query(() => {
    return { message: "hello from backend" }
  }),
  echo: t.procedure.input(z.object({ text: z.string() })).mutation(({ input }) => {
    return { text: input.text }
  }),
})

export type AppRouter = typeof appRouter
