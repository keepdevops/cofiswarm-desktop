-- Lessons learned from upvoted runs, one per run. `embedding` is the run's PROMPT, so a
-- similar prompt finds the lesson. Not in `chunks`, so /retrieve never returns one.
CREATE TABLE IF NOT EXISTS lessons (
    run_id     TEXT        PRIMARY KEY,
    session_id TEXT        NOT NULL,
    mode       TEXT        NOT NULL,
    prompt     TEXT        NOT NULL,
    lesson     TEXT        NOT NULL,
    embedding  vector(768) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS lessons_embedding_hnsw
    ON lessons USING hnsw (embedding vector_cosine_ops);

-- One vote per later run that was given the lesson. A voter's row outlives the voter.
CREATE TABLE IF NOT EXISTS lesson_votes (
    lesson_run_id TEXT NOT NULL REFERENCES lessons(run_id) ON DELETE CASCADE,
    voter_run_id  TEXT NOT NULL,
    verdict       TEXT NOT NULL CHECK (verdict IN ('up', 'down')),
    PRIMARY KEY (lesson_run_id, voter_run_id)
);
