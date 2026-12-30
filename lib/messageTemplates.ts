import { z } from "zod";
import type { MessageTemplate } from "@prisma/client";
import type { MessageTemplateDTO } from "@/lib/types";

/** Saved WhatsApp messages of an organization ("Mis mensajes"): limits shared by the API and the screen. */
export const MAX_TEMPLATES = 50;
export const MAX_TEMPLATE_NAME = 60;
export const MAX_TEMPLATE_BODY = 4000;

export const templateInputSchema = z.object({
  name: z.string().trim().min(1).max(MAX_TEMPLATE_NAME),
  body: z.string().trim().min(1).max(MAX_TEMPLATE_BODY),
});

export function toTemplateDTO(t: MessageTemplate): MessageTemplateDTO {
  return { id: t.id, name: t.name, body: t.body, updatedAt: t.updatedAt.toISOString() };
}
