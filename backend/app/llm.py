"""Optional Claude call used ONLY to narrate results. It never decides allocations or dispatch."""
import os


def summarize(data: dict):
    fallback = "Deterministic summary (no LLM): " + "; ".join(f"{k}={v}" for k, v in data.items())
    key = os.getenv("ANTHROPIC_API_KEY")
    if not key:
        return fallback, True
    try:
        import anthropic
        c = anthropic.Anthropic(api_key=key, timeout=15)
        r = c.messages.create(
            model=os.getenv("CLAUDE_MODEL", "claude-sonnet-5-5"), max_tokens=300,
            system="Summarise emergency-logistics recommendations in 3 sentences. Use only the given facts. "
                   "You do not make decisions; a human operator approves everything.",
            messages=[{"role": "user", "content": str(data)}])
        return "".join(b.text for b in r.content if b.type == "text"), False
    except Exception:
        return fallback, True
