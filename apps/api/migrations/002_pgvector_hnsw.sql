CREATE INDEX IF NOT EXISTS idx_repertoire_nodes_structure_hnsw
    ON repertoire_nodes
    USING hnsw (structure_embedding vector_cosine_ops);
