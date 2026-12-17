"use client";

export interface RepertoireTreeNode {
  node_id: string;
  ply: number;
  parent_normalized_fen: string | null;
  normalized_fen: string;
  move_uci: string;
  move_san: string;
  eco_code: string | null;
  opening_name: string | null;
  theory_comment: string | null;
  nags: number[];
  is_user_move: boolean;
  is_due: boolean;
  line_sans: string[];
}

interface RepertoireTreePanelProps {
  title: string;
  side: "white" | "black";
  nodes: RepertoireTreeNode[];
  loading: boolean;
  onSelectDueNode?: (nodeId: string) => void;
}

function formatMoveLabel(ply: number, san: string): string {
  const moveNum = Math.ceil(ply / 2);
  const isWhitePly = ply % 2 === 1;
  return isWhitePly ? `${moveNum}. ${san}` : `${moveNum}... ${san}`;
}

export default function RepertoireTreePanel({
  title,
  side,
  nodes,
  loading,
  onSelectDueNode,
}: RepertoireTreePanelProps) {
  if (loading) {
    return (
      <div className="surface-card" style={{ padding: "24px", color: "var(--muted)" }}>
        Loading repertoire move tree...
      </div>
    );
  }

  if (nodes.length === 0) {
    return (
      <div className="surface-card" style={{ padding: "24px", color: "var(--muted)" }}>
        No moves found in this repertoire.
      </div>
    );
  }

  return (
    <div className="surface-card" style={{ display: "grid", gap: "12px" }}>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: "10px",
          flexWrap: "wrap",
        }}
      >
        <div>
          <strong style={{ fontSize: "0.98rem" }}>{title}</strong>
          <div style={{ fontSize: "0.78rem", color: "var(--muted)", marginTop: "2px" }}>
            Playing as {side === "white" ? "White" : "Black"} · {nodes.length} indexed moves
          </div>
        </div>
        <span className="badge mono">
          {nodes.filter((n) => n.is_due).length} due
        </span>
      </div>

      <div style={{ display: "grid", gap: "6px", maxHeight: "620px", overflowY: "auto", paddingRight: "4px" }}>
        {nodes.map((node) => {
          const indentPx = Math.min((node.ply - 1) * 14, 140);
          return (
            <div
              key={node.node_id}
              style={{
                marginLeft: `${indentPx}px`,
                padding: "8px 11px",
                borderRadius: "var(--radius-sm)",
                background: node.is_user_move ? "var(--bg-elevated)" : "var(--bg-inset)",
                border: node.is_due
                  ? "1px solid rgba(229, 184, 105, 0.45)"
                  : "1px solid var(--border)",
                display: "grid",
                gap: "4px",
              }}
            >
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: "8px",
                  flexWrap: "wrap",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  <span
                    className="mono"
                    style={{
                      fontWeight: node.is_user_move ? 700 : 500,
                      fontSize: "0.84rem",
                      color: node.is_user_move ? "var(--accent)" : "var(--text-soft)",
                    }}
                  >
                    {formatMoveLabel(node.ply, node.move_san)}
                  </span>
                  <span style={{ fontSize: "0.72rem", color: "var(--muted)" }}>
                    {node.is_user_move ? "Your move" : "Opponent"}
                  </span>
                </div>

                {node.is_due && (
                  <button
                    type="button"
                    className="btn-ghost accent"
                    style={{ padding: "3px 8px", fontSize: "0.72rem" }}
                    onClick={() => onSelectDueNode?.(node.node_id)}
                  >
                    Drill Now →
                  </button>
                )}
              </div>

              {node.theory_comment && (
                <div style={{ fontSize: "0.78rem", color: "var(--muted)", lineHeight: 1.4 }}>
                  {node.theory_comment}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
