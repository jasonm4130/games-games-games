import { Send, Square } from "lucide-react";
import { type FormEvent, useState } from "react";

interface Props {
  gameName: string;
  isStreaming: boolean;
  onSend: (text: string) => void;
  onStop: () => void;
}

/** Pinned bottom ledger composer for submitting a rules question or halting a stream. */
export function ChatComposer({ gameName, isStreaming, onSend, onStop }: Props) {
  const [input, setInput] = useState("");

  function submit(event: FormEvent) {
    event.preventDefault();
    const text = input.trim();
    if (!text || isStreaming) return;
    setInput("");
    onSend(text);
  }

  return (
    <form
      onSubmit={submit}
      className="flex shrink-0 items-center gap-2 border-t border-espresso-700/15 bg-parchment-200/75 p-3 shadow-[inset_0_1px_0_rgba(255,253,246,0.65)] sm:gap-2.5 sm:px-5 sm:py-3.5"
    >
      <input
        value={input}
        onChange={(event) => setInput(event.target.value)}
        placeholder={`Ask the goblin a ${gameName} rules question…`}
        aria-label="Rules question"
        className="min-w-0 flex-1 rounded-xl border border-brass-700/30 bg-parchment-50/95 px-3.5 py-2.5 text-base text-espresso-950 shadow-[inset_0_2px_4px_rgba(35,23,14,0.08)] transition-[border-color,box-shadow] placeholder:text-espresso-700/75 focus:border-baize-700 focus:shadow-[inset_0_2px_4px_rgba(35,23,14,0.08),0_0_0_3px_rgba(26,69,51,0.14)] focus:outline-none sm:text-[15px]"
      />
      {isStreaming ? (
        <button
          type="button"
          onClick={onStop}
          className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-xl border border-wax-700 bg-gradient-to-b from-wax-600 to-wax-700 px-4 py-2.5 font-mono text-[11px] font-bold tracking-[0.08em] text-parchment-50 uppercase shadow-[0_2px_6px_rgba(35,10,10,0.34),inset_0_1px_0_rgba(255,230,225,0.28)] transition-transform active:translate-y-px"
        >
          <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
          <span>Stop</span>
        </button>
      ) : (
        <button
          type="submit"
          disabled={!input.trim()}
          className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-xl border border-brass-700/60 bg-gradient-to-b from-brass-200 via-brass-400 to-brass-500 px-4 py-2.5 font-mono text-[11px] font-bold tracking-[0.08em] text-espresso-950 uppercase shadow-[0_2px_6px_rgba(35,23,14,0.28),inset_0_1px_0_rgba(255,250,235,0.68)] transition-all hover:brightness-105 active:translate-y-px disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:brightness-100"
        >
          <span>Ask</span>
          <Send className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      )}
    </form>
  );
}
