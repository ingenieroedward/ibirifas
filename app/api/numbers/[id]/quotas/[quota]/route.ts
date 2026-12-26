import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { BODY_LIMITS, readJsonBody } from "@/lib/body";
import { getCurrentUser, tenantIdFor } from "@/lib/session";
import { numberInclude, toNumberDTO } from "@/lib/numberDto";
import { publishRaffleChange } from "@/lib/realtime";
import { logActivity } from "@/lib/activity";
import { paidAtProblem } from "@/lib/paidAt";

const schema = z.object({ paidAt: z.string().datetime({ offset: true }) });

/**
 * Changes when an installment was paid (the organizer only): a transfer that arrived on time but was registered
 * later. It decides whether the number plays a stage; a stage result already registered isn't recomputed (undo it
 * and register it again). Recorded in the activity log.
 */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string; quota: string }> }) {
  const user = await getCurrentUser(req);
  if (!user) return NextResponse.json({ error: "No autenticado" }, { status: 401 });
  if (user.role !== "ORGANIZER") return NextResponse.json({ error: "Solo el organizador puede cambiar la fecha de un pago." }, { status: 403 });

  const { id, quota: quotaParam } = await params;
  const quotaNumber = Number(quotaParam);
  if (!Number.isInteger(quotaNumber) || quotaNumber < 1) return NextResponse.json({ error: "Cuota no encontrada" }, { status: 404 });

  const body = await readJsonBody(req, BODY_LIMITS.small);
  if (!body.ok) return body.response;
  const parsed = schema.safeParse(body.value);
  if (!parsed.success) return NextResponse.json({ error: "Datos inválidos" }, { status: 400 });
  const paidAt = new Date(parsed.data.paidAt);
  const problem = paidAtProblem(paidAt);
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });

  const number = await prisma.raffleNumber.findUnique({
    where: { id },
    select: { id: true, value: true, raffleId: true, buyerName: true, raffle: { select: { ownerId: true, name: true } } },
  });
  const tenantId = tenantIdFor(user);
  if (!number || !tenantId || number.raffle.ownerId !== tenantId) return NextResponse.json({ error: "Número no encontrado" }, { status: 404 });

  const quota = await prisma.numberQuota.findUnique({ where: { numberId_quota: { numberId: id, quota: quotaNumber } } });
  if (!quota) return NextResponse.json({ error: "Esa cuota no está pagada." }, { status: 404 });

  await prisma.numberQuota.update({ where: { id: quota.id }, data: { paidAt } });
  publishRaffleChange(number.raffleId);
  void logActivity({
    ownerId: tenantId,
    actorName: user.name,
    action: "quota.dateChanged",
    targetName: number.raffle.name,
    details: { number: number.value, buyerName: number.buyerName, quota: quotaNumber, from: quota.paidAt.toISOString(), to: paidAt.toISOString() },
  });

  const updated = await prisma.raffleNumber.findUniqueOrThrow({ where: { id }, include: numberInclude });
  return NextResponse.json(toNumberDTO(updated));
}
