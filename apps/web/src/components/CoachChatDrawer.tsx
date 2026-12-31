"use client";

import { useEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/api";

interface ChatMessage {
  role: "user" | "coach";
  text: string;
  source?: string;
}

const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

const QUICK_PROMPTS = [
  "How should I review a lost game?",
  "Give me a 3-step blunder check",
  "How do I balance openings vs tactics?",
];

interface CoachChatDrawerProps {
  activeTab: string;
}

export default function CoachChatDrawer({ activeTab }: CoachChatDrawerProps) {
  const [open, setOpen] = useState(false);
  const [provider, setProvider] = useState<"auto" | "gemini" | "openai" | "neuro-symbolic">("auto");
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (open && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, open, loading]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  const sendMessage = async (textOverride?: string) => {
    const q = (textOverride ?? input).trim();
    if (!q || loading) return;

    setLoading(true);
    setError(null);
    if (!textOverride) setInput("");

    const priorTurns = messages.map((m) => ({ role: m.role, text: m.text }));
    setMessages((prev) => [...prev, { role: "user", text: q }]);

    try {
      const res = await apiFetch("/api/coaching/guided-review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fen_before: START_FEN,
          played_move_san: "—",
          best_move_san: null,
          best_pv_san: [],
          classification: "good",
          win_loss: 0,
          cp_loss: 0,
          opening_name: `General coaching (${activeTab})`,
          phase: "middlegame",
          user_thought: "",
          provider,
          follow_up_question: q,
          chat_history: priorTurns,
        }),
      });
      if (!res.ok) {
        throw new Error(`Coach request failed (${res.status}).`);
      }
      const data = await res.json();
      const fb = data?.feedback;
      const replyText = fb
        ? [fb.acknowledgement, fb.what_went_wrong, fb.thinking_fix].filter(Boolean).join(" ")
        : "I couldn't generate a reply right now.";
      setMessages((prev) => [
        ...prev,
        { role: "coach", text: replyText, source: fb?.source },
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not reach coach API.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      {!open && (
        <button
          type="button"
          className="coach-fab"
          onClick={() => setOpen(true)}
          title="Open multi-turn AI Coach chat"
          aria-label="Ask AI Coach"
        >
          <span>💬</span>
          <span>Ask Coach</span>
        </button>
      )}

      {open && (
        <aside className="coach-drawer" aria-label="AI Coach Chat">
          <div className="coach-drawer-header">
            <div style={{ display: "grid", gap: "1px" }}>
              <strong style={{ fontSize: "0.94rem" }}>AI Coach</strong>
              <span style={{ fontSize: "0.72rem", color: "var(--muted)" }}>
                Multi-turn chess coaching
              </span>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
              <select
                className="select-input"
                value={provider}
                onChange={(e) =>
                  setProvider(e.target.value as "auto" | "gemini" | "openai" | "neuro-symbolic")
                }
                aria-label="Coach provider"
                style={{ width: "auto", padding: "3px 7px", fontSize: "0.72rem" }}
              >
                <option value="auto">Auto</option>
                <option value="gemini">Gemini</option>
                <option value="openai">OpenAI</option>
                <option value="neuro-symbolic">Built-in</option>
              </select>
              {messages.length > 0 && (
                <button
                  type="button"
                  className="btn-ghost"
                  style={{ padding: "3px 7px", fontSize: "0.72rem" }}
                  onClick={() => {
                    setMessages([]);
                    setError(null);
                  }}
                >
                  Clear
                </button>
              )}
              <button
                type="button"
                className="btn-ghost"
                style={{ padding: "3px 8px", fontSize: "0.86rem" }}
                onClick={() => setOpen(false)}
                aria-label="Close coach chat"
              >
                ×
              </button>
            </div>
          </div>

          <div className="coach-drawer-body" ref={scrollRef}>
            {messages.length === 0 ? (
              <div style={{ display: "grid", gap: "8px" }}>
                <p style={{ margin: 0, fontSize: "0.82rem", color: "var(--muted)", lineHeight: 1.45 }}>
                  Ask any chess question, or follow up on a plan, opening, or blunder.
                </p>
                <div style={{ display: "grid", gap: "6px" }}>
                  {QUICK_PROMPTS.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      className="btn-ghost"
                      style={{
                        textAlign: "left",
                        fontSize: "0.78rem",
                        padding: "7px 10px",
                      }}
                      onClick={() => void sendMessage(prompt)}
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div style={{ display: "grid", gap: "8px" }}>
                {messages.map((m, idx) => (
                  <div
                    key={idx}
                    className={`coach-msg ${m.role === "user" ? "user" : "coach"}`}
                  >
                    <div style={{ fontSize: "0.81rem", lineHeight: 1.45 }}>{m.text}</div>
                    {m.source && (
                      <div className="mono" style={{ fontSize: "0.66rem", color: "var(--muted)", marginTop: "3px" }}>
                        via {m.source}
                      </div>
                    )}
                  </div>
                ))}
                {loading && (
                  <div className="coach-msg coach" style={{ color: "var(--muted)", fontSize: "0.8rem" }}>
                    Thinking…
                  </div>
                )}
              </div>
            )}
            {error && (
              <div style={{ fontSize: "0.76rem", color: "var(--bad)", marginTop: "6px" }}>
                {error}
              </div>
            )}
          </div>

          <form
            className="coach-drawer-footer"
            onSubmit={(e) => {
              e.preventDefault();
              void sendMessage();
            }}
          >
            <input
              type="text"
              className="text-input"
              placeholder="Ask a follow-up…"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              style={{ flex: 1, fontSize: "0.82rem", padding: "7px 10px" }}
            />
            <button
              type="submit"
              className="btn-primary"
              disabled={loading || !input.trim()}
              style={{ padding: "7px 12px", fontSize: "0.8rem" }}
            >
              Send
            </button>
          </form>
        </aside>
      )}
    </>
  );
}
