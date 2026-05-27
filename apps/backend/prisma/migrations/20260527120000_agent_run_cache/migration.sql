-- CreateTable
CREATE TABLE IF NOT EXISTS "agent_run_cache" (
    "cache_key" TEXT NOT NULL,
    "result" JSONB NOT NULL,
    "branch" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_run_cache_pkey" PRIMARY KEY ("cache_key")
);
