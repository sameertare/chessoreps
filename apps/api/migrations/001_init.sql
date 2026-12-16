CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "vector";

CREATE TABLE IF NOT EXISTS repertoires (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL,
    title TEXT NOT NULL,
    side VARCHAR(5) NOT NULL CHECK (side IN ('white', 'black')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS repertoire_nodes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    repertoire_id UUID NOT NULL REFERENCES repertoires(id) ON DELETE CASCADE,
    normalized_fen TEXT NOT NULL,
    parent_normalized_fen TEXT,
    move_uci VARCHAR(8) NOT NULL,
    move_san VARCHAR(16) NOT NULL,
    eco_code VARCHAR(8),
    opening_name TEXT,
    theory_comment TEXT,
    nags INT[] NOT NULL DEFAULT '{}',
    is_user_move BOOLEAN NOT NULL DEFAULT TRUE,
    structure_embedding VECTOR(768),
    UNIQUE (repertoire_id, normalized_fen, move_uci)
);

CREATE INDEX IF NOT EXISTS idx_nodes_norm_fen
    ON repertoire_nodes (repertoire_id, normalized_fen);

CREATE INDEX IF NOT EXISTS idx_nodes_parent_norm_fen
    ON repertoire_nodes (repertoire_id, parent_normalized_fen);

CREATE TABLE IF NOT EXISTS user_srs_cards (
    user_id UUID NOT NULL,
    node_id UUID NOT NULL REFERENCES repertoire_nodes(id) ON DELETE CASCADE,
    card_state JSONB NOT NULL,
    due_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_reviewed_at TIMESTAMPTZ,
    PRIMARY KEY (user_id, node_id)
);

CREATE INDEX IF NOT EXISTS idx_srs_due
    ON user_srs_cards (user_id, due_at);

CREATE TABLE IF NOT EXISTS coaching_cache (
    cache_key TEXT PRIMARY KEY,
    coaching_json JSONB NOT NULL,
    model_version VARCHAR(32) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
