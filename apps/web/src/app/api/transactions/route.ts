import { NextResponse } from "next/server";
import { CreateTransactionInputSchema, TransactionsQuerySchema } from "@lino/contracts";
import { getDb, withUserContext } from "@lino/db";
import { errorResponse, unauthorized } from "@/server/errors";
import { parseBody, parseValue } from "@/server/http";
import { getSessionUser } from "@/server/session";
import { createTransaction, listTransactions } from "@/server/transactions";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const user = await getSessionUser(request.headers);
    if (!user) return unauthorized();

    const query = parseValue(Object.fromEntries(new URL(request.url).searchParams), TransactionsQuerySchema);
    const rows = await withUserContext(getDb(), user.id, (tx) => listTransactions(tx, query.limit));
    return NextResponse.json(rows);
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const user = await getSessionUser(request.headers);
    if (!user) return unauthorized();

    const input = await parseBody(request, CreateTransactionInputSchema);
    const { result, replayed } = await withUserContext(getDb(), user.id, (tx) =>
      createTransaction(tx, user.id, input),
    );
    return NextResponse.json(result, { status: replayed ? 200 : 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
