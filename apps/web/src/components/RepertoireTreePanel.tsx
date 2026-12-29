"use client";

import { FormEvent, useEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/api";

const START_NORMALIZED_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -";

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
  repertoireId: string;
  title: string;
  side: "white" | "black";
  nodes: RepertoireTreeNode[];
  loading: boolean;
  onSelectDueNode?: (nodeId: string) => void;
  onTreeChanged?: () => Promise<void> | void;
}

function formatMoveLabel(ply: number, san: string): string {
  const moveNum = Math.ceil(ply / 2);
  const isWhitePly = ply % 2 === 1;
  return isWhitePly ? `${moveNum}. ${san}` : `${moveNum}... ${san}`;
}

export default function RepertoireTreePanel({
  repertoireId,
  title,
  side,
  nodes,
  loading,
  onSelectDueNode,
  onTreeChanged,
}: RepertoireTreePanelProps) {
  const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [savingNote, setSavingNote] = useState(false);

  const [addingTarget, setAddingTarget] = useState<{
    key: string;
    parentFen: string;
  } | null>(null);
  const [newMoveInput, setNewMoveInput] = useState("");
  const [newMoveNote, setNewMoveNote] = useState("");
  const [addingMove, setAddingMove] = useState(false);

  const [exporting, setExporting] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; isError: boolean } | null>(null);
  const activeRepIdRef = useRef(repertoireId);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    activeRepIdRef.current = repertoireId;
    setEditingNodeId(null);
    setAddingTarget(null);
    setNoteDraft("");
    setNewMoveInput("");
    setNewMoveNote("");
    setFeedback(null);
  }, [repertoireId]);

  const handleExportPgn = async () => {
    const reqRepId = repertoireId;
    setExporting(true);
    setFeedback(null);
    try {
      const res = await apiFetch(`/api/repertoires/${reqRepId}/export`);
      if (!res.ok) throw new Error("Failed to export PGN");
      const data: { filename: string; pgn: string } = await res.json();
      if (!mountedRef.current || activeRepIdRef.current !== reqRepId) return;
      const blob = new Blob([data.pgn], { type: "application/x-chess-pgn;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = data.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setFeedback({ text: `Exported ${data.filename}`, isError: false });
    } catch (err) {
      if (mountedRef.current && activeRepIdRef.current === reqRepId) {
        setFeedback({ text: err instanceof Error ? err.message : "Export error", isError: true });
      }
    } finally {
      if (mountedRef.current && activeRepIdRef.current === reqRepId) {
        setExporting(false);
      }
    }
  };

  const handleStartEditNote = (node: RepertoireTreeNode) => {
    setAddingTarget(null);
    setEditingNodeId(node.node_id);
    setNoteDraft(node.theory_comment ?? "");
    setFeedback(null);
  };

  const handleSaveNote = async (e: FormEvent, nodeId: string) => {
    e.preventDefault();
    const reqRepId = repertoireId;
    setSavingNote(true);
    setFeedback(null);
    try {
      const res = await apiFetch(`/api/nodes/${nodeId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ theory_comment: noteDraft }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.detail ?? "Failed to update note");
      }
      if (!mountedRef.current || activeRepIdRef.current !== reqRepId) return;
      setEditingNodeId(null);
      setFeedback({ text: "Saved theory note.", isError: false });
      await onTreeChanged?.();
    } catch (err) {
      if (mountedRef.current && activeRepIdRef.current === reqRepId) {
        setFeedback({ text: err instanceof Error ? err.message : "Save error", isError: true });
      }
    } finally {
      if (mountedRef.current && activeRepIdRef.current === reqRepId) {
        setSavingNote(false);
      }
    }
  };

  const handleOpenAddMove = (key: string, parentFen: string) => {
    setEditingNodeId(null);
    setAddingTarget({ key, parentFen });
    setNewMoveInput("");
    setNewMoveNote("");
    setFeedback(null);
  };

  const handleAddMove = async (e: FormEvent, parentFen: string) => {
    e.preventDefault();
    if (!newMoveInput.trim()) return;
    const reqRepId = repertoireId;
    setAddingMove(true);
    setFeedback(null);
    try {
      const res = await apiFetch(`/api/repertoires/${reqRepId}/nodes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          parent_normalized_fen: parentFen,
          move: newMoveInput.trim(),
          theory_comment: newMoveNote.trim() || null,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.detail ?? "Failed to add move");
      }
      const created = await res.json();
      if (!mountedRef.current || activeRepIdRef.current !== reqRepId) return;
      setAddingTarget(null);
      setNewMoveInput("");
      setNewMoveNote("");
      setFeedback({ text: `Added ${created.move_san}.`, isError: false });
      await onTreeChanged?.();
    } catch (err) {
      if (mountedRef.current && activeRepIdRef.current === reqRepId) {
        setFeedback({ text: err instanceof Error ? err.message : "Add move error", isError: true });
      }
    } finally {
      if (mountedRef.current && activeRepIdRef.current === reqRepId) {
        setAddingMove(false);
      }
    }
  };

  if (loading) {
    return (
      <div className="surface-card" style={{ padding: "24px", color: "var(--muted)" }}>
        Loading repertoire move tree...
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
        <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center" }}>
          <span className="badge mono">
            {nodes.filter((n) => n.is_due).length} due
          </span>
          <button
            type="button"
            className="btn-ghost"
            onClick={() => {
              const rootFen =
                nodes.find((n) => n.parent_normalized_fen === START_NORMALIZED_FEN)
                  ?.parent_normalized_fen ??
                nodes[0]?.parent_normalized_fen ??
                START_NORMALIZED_FEN;
              handleOpenAddMove("__root__", rootFen);
            }}
            style={{ fontSize: "0.76rem" }}
          >
            + Add Root Move
          </button>
          <button
            type="button"
            className="btn-ghost accent"
            disabled={exporting || nodes.length === 0}
            onClick={handleExportPgn}
            style={{ fontSize: "0.76rem" }}
          >
            {exporting ? "Exporting..." : "Export .pgn"}
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={feedback.isError ? "badge" : "badge eco"}
          style={{
            width: "fit-content",
            ...(feedback.isError
              ? { color: "var(--bad)", borderColor: "var(--bad)" }
              : {}),
          }}
        >
          {feedback.text}
        </div>
      )}

      {addingTarget?.key === "__root__" && (
        <form
          onSubmit={(e) => handleAddMove(e, addingTarget.parentFen)}
          style={{
            display: "grid",
            gap: "8px",
            padding: "10px",
            borderRadius: "var(--radius-sm)",
            background: "var(--bg-inset)",
            border: "1px solid var(--accent)",
          }}
        >
          <div style={{ fontSize: "0.78rem", fontWeight: 600, color: "var(--accent)" }}>
            Add Move from Starting Position
          </div>
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
            <input
              type="text"
              className="text-input mono"
              value={newMoveInput}
              onChange={(e) => setNewMoveInput(e.target.value)}
              placeholder="SAN or UCI (e.g. e4 or d2d4)"
              style={{ flex: "1 1 160px" }}
            />
            <input
              type="text"
              className="text-input"
              value={newMoveNote}
              onChange={(e) => setNewMoveNote(e.target.value)}
              placeholder="Optional theory note"
              style={{ flex: "2 1 220px" }}
            />
          </div>
          <div style={{ display: "flex", gap: "6px" }}>
            <button type="submit" className="btn-primary" disabled={addingMove} style={{ padding: "5px 12px", fontSize: "0.78rem" }}>
              {addingMove ? "Adding..." : "Add Move"}
            </button>
            <button type="button" className="btn-ghost" onClick={() => setAddingTarget(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {nodes.length === 0 ? (
        <div style={{ padding: "12px 0", color: "var(--muted)", fontSize: "0.86rem" }}>
          No moves found in this repertoire yet. Use &quot;+ Add Root Move&quot; above to start building it.
        </div>
      ) : (
        <div style={{ display: "grid", gap: "6px", maxHeight: "620px", overflowY: "auto", paddingRight: "4px" }}>
          {nodes.map((node) => {
            const indentPx = Math.min((node.ply - 1) * 14, 140);
            const isEditing = editingNodeId === node.node_id;
            const isAddingChild = addingTarget?.key === node.node_id;
            return (
              <div
                key={node.node_id}
                style={{
                  marginLeft: `${indentPx}px`,
                  padding: "8px 11px",
                  borderRadius: "var(--radius-sm)",
                  background: node.is_user_move ? "var(--bg-elevated)" : "var(--bg-inset)",
                  border: node.is_due
                    ? "1px solid color-mix(in srgb, var(--accent) 45%, transparent)"
                    : "1px solid var(--border)",
                  display: "grid",
                  gap: "6px",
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

                  <div style={{ display: "flex", gap: "5px", flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className="btn-ghost"
                      style={{ padding: "3px 7px", fontSize: "0.71rem" }}
                      onClick={() => handleStartEditNote(node)}
                    >
                      {node.theory_comment ? "Edit Note" : "+ Note"}
                    </button>
                    <button
                      type="button"
                      className="btn-ghost"
                      style={{ padding: "3px 7px", fontSize: "0.71rem" }}
                      onClick={() => handleOpenAddMove(node.node_id, node.normalized_fen)}
                    >
                      + Reply
                    </button>
                    {node.is_due && onSelectDueNode && (
                      <button
                        type="button"
                        className="btn-ghost accent"
                        style={{ padding: "3px 8px", fontSize: "0.71rem" }}
                        onClick={() => onSelectDueNode(node.node_id)}
                      >
                        Drill →
                      </button>
                    )}
                  </div>
                </div>

                {node.theory_comment && !isEditing && (
                  <div style={{ fontSize: "0.78rem", color: "var(--muted)", lineHeight: 1.4 }}>
                    {node.theory_comment}
                  </div>
                )}

                {isEditing && (
                  <form onSubmit={(e) => handleSaveNote(e, node.node_id)} style={{ display: "grid", gap: "6px" }}>
                    <textarea
                      rows={2}
                      className="textarea-input"
                      value={noteDraft}
                      onChange={(e) => setNoteDraft(e.target.value)}
                      placeholder="Theory explanation or plan..."
                      style={{ fontSize: "0.8rem" }}
                    />
                    <div style={{ display: "flex", gap: "6px" }}>
                      <button type="submit" className="btn-primary" disabled={savingNote} style={{ padding: "4px 10px", fontSize: "0.75rem" }}>
                        {savingNote ? "Saving..." : "Save Note"}
                      </button>
                      <button type="button" className="btn-ghost" onClick={() => setEditingNodeId(null)} style={{ fontSize: "0.75rem" }}>
                        Cancel
                      </button>
                    </div>
                  </form>
                )}

                {isAddingChild && (
                  <form onSubmit={(e) => handleAddMove(e, node.normalized_fen)} style={{ display: "grid", gap: "6px", paddingTop: "4px" }}>
                    <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                      <input
                        type="text"
                        className="text-input mono"
                        value={newMoveInput}
                        onChange={(e) => setNewMoveInput(e.target.value)}
                        placeholder={`Reply after ${node.move_san} (SAN/UCI)`}
                        style={{ flex: "1 1 140px", fontSize: "0.78rem" }}
                      />
                      <input
                        type="text"
                        className="text-input"
                        value={newMoveNote}
                        onChange={(e) => setNewMoveNote(e.target.value)}
                        placeholder="Optional note"
                        style={{ flex: "2 1 180px", fontSize: "0.78rem" }}
                      />
                    </div>
                    <div style={{ display: "flex", gap: "6px" }}>
                      <button type="submit" className="btn-primary" disabled={addingMove} style={{ padding: "4px 10px", fontSize: "0.75rem" }}>
                        {addingMove ? "Adding..." : "Add Reply"}
                      </button>
                      <button type="button" className="btn-ghost" onClick={() => setAddingTarget(null)} style={{ fontSize: "0.75rem" }}>
                        Cancel
                      </button>
                    </div>
                  </form>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
