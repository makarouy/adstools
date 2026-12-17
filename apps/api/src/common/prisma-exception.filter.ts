import { ArgumentsHost, Catch, ExceptionFilter, HttpStatus, Logger } from "@nestjs/common";
import { Prisma } from "@socialflow/database";
import type { Response } from "express";

/**
 * Turns well-understood Prisma errors into client errors instead of a 500:
 * malformed ids, missing rows, duplicates and broken references are caused by
 * the request, not by the server.
 */
@Catch(Prisma.PrismaClientKnownRequestError)
export class PrismaExceptionFilter implements ExceptionFilter {
  private readonly log = new Logger("Prisma");

  catch(e: Prisma.PrismaClientKnownRequestError, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    const map: Record<string, [number, string]> = {
      P2023: [HttpStatus.BAD_REQUEST, "Invalid id"],
      P2025: [HttpStatus.NOT_FOUND, "Not found"],
      P2002: [HttpStatus.CONFLICT, "Already exists"],
      P2003: [HttpStatus.BAD_REQUEST, "Referenced item does not exist"],
    };
    const hit = map[e.code];
    if (!hit) {
      this.log.error(`${e.code}: ${e.message}`);
      res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({ statusCode: 500, message: "Internal server error" });
      return;
    }
    res.status(hit[0]).json({ statusCode: hit[0], message: hit[1] });
  }
}
