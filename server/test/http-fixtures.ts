/** Stand-in replies, free of test tools so they can also run inside the Worker. */
export const deepgramReply = (transcript: string) => ({ results: { channels: [{ alternatives: [{ transcript }] }] } });
/** What Whisper returns when it is sure of itself. */
export const whisperReply = (text: string, segment: object = {}, info: object = {}) => ({
  text,
  transcription_info: { language: "en", duration: 3, duration_after_vad: 2, ...info },
  segments: [{ text, avg_logprob: -0.2, no_speech_prob: 0.01, compression_ratio: 1.1, ...segment }],
});
export const claudeJson = (value: unknown) => claudeReply(JSON.stringify(value));
export const claudeReply = (text: string, stop_reason = "end_turn") => ({
  id: "msg_1",
  type: "message",
  role: "assistant",
  model: "test",
  content: [
    { type: "thinking", thinking: "", signature: "x" },
    { type: "text", text },
  ],
  stop_reason,
  usage: { input_tokens: 1, output_tokens: 1 },
});

export const ANALYSIS = {
  title: "Team meeting",
  summary: "We planned the week.",
  notes: ["Budget is 500 dollars."],
  reminders: [
    { text: "Call Ana tomorrow at 3 pm", at: "2026-12-24T15:00" },
    { text: "Buy paper next week", at: null },
  ],
  flashcards: [{ q: "What is the budget?", a: "500 dollars" }],
};
