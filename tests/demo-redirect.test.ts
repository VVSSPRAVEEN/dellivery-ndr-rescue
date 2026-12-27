import { describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/server/app.js";
import { loadConfig } from "../src/server/config.js";
import type { ConversationService } from "../src/server/conversation.js";
import type { ConversationRecord, MessageRecord, Store } from "../src/server/store.js";
import type { TmsClient } from "../src/server/tms.js";

describe("demo redirect isolation", () => {
  it("keeps tokenized web chat working while the Twilio redirect is configured", async () => {
    const config = loadConfig({
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
      APP_SECRET: "demo-redirect-test-app-secret-0123456789",
      SESSION_SECRET: "demo-redirect-test-session-secret-0123456789",
      DEMO_REDIRECT_PHONE: "+919876543210",
      WHATSAPP_ENABLED: "true",
      TWILIO_ACCOUNT_SID: "AC123",
      TWILIO_AUTH_TOKEN: "token-123",
      TWILIO_WHATSAPP_FROM: "whatsapp:+14155238886",
    });
    const token = "tok_demo_web_chat_1234567890";
    const createdAt = new Date("2026-12-27T10:00:00.000Z");
    const conversation = {
      id: "conv_demo_web",
      publicToken: token,
      brand: "dellivery",
      status: "open",
      language: "en",
    } as unknown as ConversationRecord;
    let messages: MessageRecord[] = [
      {
        id: 1,
        conversationId: conversation.id,
        sender: "agent",
        body: "Hi, can we retry your delivery?",
        kind: "greeting",
        meta: null,
        createdAt,
      },
    ];
    const receiveByToken = vi.fn(async (_token: string, text: string) => {
      messages = [
        ...messages,
        {
          id: messages.length + 1,
          conversationId: conversation.id,
          sender: "customer",
          body: text,
          kind: "user",
          meta: null,
          createdAt,
        },
        {
          id: messages.length + 2,
          conversationId: conversation.id,
          sender: "agent",
          body: "Yes, we can reschedule tomorrow.",
          kind: "reply",
          meta: null,
          createdAt,
        },
      ];
      return { replies: ["Yes, we can reschedule tomorrow."] };
    });
    const store = {
      getConversationByToken: vi.fn(async (value: string) =>
        value === token ? conversation : null,
      ),
      getBrandConfig: vi.fn(async () => ({
        displayName: "Dellivery",
      })),
      listMessages: vi.fn(async () => messages),
    } as unknown as Store;
    const app = await buildApp({
      config,
      store,
      tms: {} as unknown as TmsClient,
      conversations: { receiveByToken } as unknown as ConversationService,
      logger: false,
    });
    try {
      const opened = await app.inject({
        method: "GET",
        url: `/api/chat/${token}`,
      });
      expect(opened.statusCode).toBe(200);
      expect(opened.json()).toMatchObject({
        brand: "Dellivery",
        status: "open",
        canReply: true,
      });

      const replied = await app.inject({
        method: "POST",
        url: `/api/chat/${token}/messages`,
        payload: { text: "Please deliver tomorrow" },
      });
      expect(replied.statusCode).toBe(200);
      expect(receiveByToken).toHaveBeenCalledWith(token, "Please deliver tomorrow");
      expect(replied.json()).toMatchObject({
        canReply: true,
        messages: [
          { sender: "agent", body: "Hi, can we retry your delivery?" },
          { sender: "customer", body: "Please deliver tomorrow" },
          { sender: "agent", body: "Yes, we can reschedule tomorrow." },
        ],
      });
    } finally {
      await app.close();
    }
  });
});
