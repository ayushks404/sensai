import { Inngest } from "inngest";

export const inngest = new Inngest({
  id: "sensei", // Unique app ID
  name: "sensei",
  credentials: {
    gemini: {
      apiKey: process.env.GEMINI_API_KEY,
    },
  },
});
