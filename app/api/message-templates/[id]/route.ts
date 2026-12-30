import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { BODY_LIMITS, readJsonBody } from "@/lib/body";
import { getCurrentUser, tenantIdFor } from "@/lib/session";
import { templateInputSchema, toTemplateDTO } from "@/lib/messageTemplates";

type Params = { params: Promise<{ id: string }> };

async function owned(req: NextRequest, { params }: Params) {
  const user = await getCurrentUser(req);
  if (!user) return { error: NextResponse.json({ error: "No autenticado" }, { status: 401 }) };
  const tenantId = tenantIdFor(user);
  if (user.role !== "ORGANIZER" || !tenantId) return { error: NextResponse.json({ error: "Solo el organizador" }, { status: 403 }) };
  const { id } = await params;
  const row = await prisma.messageTemplate.findUnique({ where: { id } });
  if (!row || row.ownerId !== tenantId) return { error: NextResponse.json({ error: "Mensaje no encontrado" }, { status: 404 }) };
  return { row };
}

/** Renames or rewrites a saved message. */
export async function PATCH(req: NextRequest, ctx: Params) {
  const found = await owned(req, ctx);
  if ("error" in found) return found.error;
  const body = await readJsonBody(req, BODY_LIMITS.small);
  if (!body.ok) return body.response;
  const parsed = templateInputSchema.safeParse(body.value);
  if (!parsed.success) return NextResponse.json({ error: "Ponle un nombre y escribe el mensaje." }, { status: 400 });
  const row = await prisma.messageTemplate.update({ where: { id: found.row.id }, data: parsed.data });
  return NextResponse.json(toTemplateDTO(row));
}

export async function DELETE(req: NextRequest, ctx: Params) {
  const found = await owned(req, ctx);
  if ("error" in found) return found.error;
  await prisma.messageTemplate.delete({ where: { id: found.row.id } });
  return NextResponse.json({ ok: true });
}
