import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { BODY_LIMITS, readJsonBody } from "@/lib/body";
import { getCurrentUser, tenantIdFor } from "@/lib/session";
import { MAX_TEMPLATES, templateInputSchema, toTemplateDTO } from "@/lib/messageTemplates";

/** The organization's saved WhatsApp messages, newest change first: the organizer and their sellers (who only send them). */
export async function GET(req: NextRequest) {
  const user = await getCurrentUser(req);
  if (!user) return NextResponse.json({ error: "No autenticado" }, { status: 401 });
  const tenantId = tenantIdFor(user);
  if (!tenantId) return NextResponse.json({ error: "Sin organización" }, { status: 403 });
  const rows = await prisma.messageTemplate.findMany({ where: { ownerId: tenantId }, orderBy: { updatedAt: "desc" } });
  return NextResponse.json(rows.map(toTemplateDTO));
}

/** Saves a new message (organizer only). */
export async function POST(req: NextRequest) {
  const user = await getCurrentUser(req);
  if (!user) return NextResponse.json({ error: "No autenticado" }, { status: 401 });
  const tenantId = tenantIdFor(user);
  if (user.role !== "ORGANIZER" || !tenantId) return NextResponse.json({ error: "Solo el organizador" }, { status: 403 });
  const body = await readJsonBody(req, BODY_LIMITS.small);
  if (!body.ok) return body.response;
  const parsed = templateInputSchema.safeParse(body.value);
  if (!parsed.success) return NextResponse.json({ error: "Ponle un nombre y escribe el mensaje." }, { status: 400 });
  const count = await prisma.messageTemplate.count({ where: { ownerId: tenantId } });
  if (count >= MAX_TEMPLATES) return NextResponse.json({ error: `Puedes guardar hasta ${MAX_TEMPLATES} mensajes. Borra alguno.` }, { status: 409 });
  const row = await prisma.messageTemplate.create({ data: { ownerId: tenantId, ...parsed.data } });
  return NextResponse.json(toTemplateDTO(row), { status: 201 });
}
