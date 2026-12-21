DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_name = 'repertoire_nodes'
          AND column_name = 'structure_embedding'
    ) AND (
        SELECT format_type(atttypid, atttypmod)
        FROM pg_attribute
        WHERE attrelid = 'repertoire_nodes'::regclass
          AND attname = 'structure_embedding'
    ) <> 'vector(1024)' THEN
        DROP INDEX IF EXISTS idx_repertoire_nodes_structure_hnsw;
        UPDATE repertoire_nodes SET structure_embedding = NULL;
        ALTER TABLE repertoire_nodes ALTER COLUMN structure_embedding TYPE VECTOR(1024);
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_repertoire_nodes_structure_hnsw
    ON repertoire_nodes
    USING hnsw (structure_embedding vector_cosine_ops);
