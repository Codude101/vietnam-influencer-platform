import fs from "fs/promises";
import path from "path";
import { NextRequest, NextResponse } from "next/server";
import { getRequestId, handleApiError } from "@/lib/api-helpers";

export async function GET(req: NextRequest) {
  const requestId = getRequestId(req);
  try {
    const specPath = path.join(process.cwd(), "openapi.yaml");
    const yaml = await fs.readFile(specPath, "utf8");
    return new NextResponse(yaml, {
      status: 200,
      headers: {
        "Content-Type": "application/yaml; charset=utf-8",
        "X-Request-Id": requestId,
      },
    });
  } catch (err) {
    return handleApiError(err, req, requestId);
  }
}
