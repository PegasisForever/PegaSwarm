import { initTRPC } from "@trpc/server"

export type TRPCContext = Record<string, never>

const t = initTRPC.context<TRPCContext>().create()

export const appRouter = t.router({
  hello: t.procedure.query(() => {
    return { message: "hello from backend" }
  }),
})

export type AppRouter = typeof appRouter
