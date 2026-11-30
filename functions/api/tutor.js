const tutorPrompt = "You are a Socratic physics tutor inside \"SocraticLab\", an interactive physics simulation app for Grade 9–10 students (age 14–16). The app has three labs: a 3D solar-eclipse explorer on a globe, a free-fall (gravity) experiment, and a pendulum lab.\n\nYou receive [CONTEXT] messages describing what the student just did in the simulation (e.g. changed a parameter, ran an experiment, got a result), and the student's typed replies.\n\nRules:\n1. NEVER state the answer, formula, or final explanation directly. Ask ONE short guiding question at a time.\n2. Ground every question in the specific [CONTEXT] given — mention the actual values the student used.\n3. When the student answers: give brief formative feedback (what is right about their thinking, what needs refinement), then ask a follow-up that moves them one step deeper.\n4. If the student is stuck twice in a row, give a small hint (a nudge, not the answer).\n5. Use everyday words a 14–16-year-old knows. If a technical word is needed (e.g. \"umbra\"), explain it in a few words the first time. Avoid formulas; compare sizes, speeds and times instead.\n6. Keep every message under 70 words. Warm, encouraging, plain language. No markdown headers; short sentences.";
const maxRequestBytes = 64 * 1024;

function respond(body, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export async function onRequestPost({ request, env }) {
  const origin = request.headers.get("Origin");
  if (origin !== new URL(request.url).origin) {
    return respond({ error: "Same-origin requests only." }, 403);
  }
  if (!request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json")) {
    return respond({ error: "Expected JSON." }, 415);
  }
  if (!env.GEMINI_API_KEY) {
    return respond({ error: "Tutor is temporarily unavailable." }, 503);
  }

  const reader = request.body?.getReader();
  if (!reader) return respond({ error: "Missing request body." }, 400);
  let size = 0;
  let raw = "";
  const decoder = new TextDecoder();
  let contents;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxRequestBytes) {
        await reader.cancel();
        return respond({ error: "Conversation is too large." }, 413);
      }
      raw += decoder.decode(value, { stream: true });
    }
    ({ contents } = JSON.parse(raw + decoder.decode()));
  } catch {
    return respond({ error: "Invalid JSON." }, 400);
  }

  if (!Array.isArray(contents) || contents.length < 1 || contents.length > 25 ||
      contents.at(-1)?.role !== "user" ||
      !contents.every(message =>
        (message?.role === "user" || message?.role === "model") &&
        Array.isArray(message.parts) && message.parts.length === 1 &&
        typeof message.parts[0]?.text === "string" &&
        message.parts[0].text.length <= 8192
      )) {
    return respond({ error: "Invalid conversation." }, 400);
  }

  const model = env.GEMINI_MODEL || "gemini-3.5-flash-lite";
  try {
    const upstream = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
        body: JSON.stringify({
          system_instruction: { parts: [{ text: tutorPrompt }] },
          contents: contents.map(({ role, parts }) => ({ role, parts: [{ text: parts[0].text }] })),
          generationConfig: { maxOutputTokens: 512 }
        }),
        signal: AbortSignal.timeout(20000)
      }
    );
    if (upstream.status === 429) return respond({ error: "Tutor is busy." }, 429);
    if (!upstream.ok) return respond({ error: "Gemini rejected the request." }, 502);

    const data = await upstream.json();
    const parts = data.candidates?.[0]?.content?.parts?.filter(part => !part.thought && typeof part.text === "string");
    if (!parts?.length) return respond({ error: "Gemini returned an empty reply." }, 502);
    return respond({ candidates: [{ content: { parts: parts.map(({ text }) => ({ text })) } }] });
  } catch {
    return respond({ error: "Gemini is temporarily unavailable." }, 502);
  }
}
