import * as bcrypt from "bcrypt";
import { createHash } from "node:crypto";

export async function generatePasswordHash(password: string): Promise<string> {
  return bcrypt.hash(password.trim(), 10);
}

export async function comparePasswordHash(
  password: string,
  passwordHash: string,
): Promise<boolean> {
  // Trimmed because generatePasswordHash stores the hash of the trimmed password
  return await bcrypt.compare(password.trim(), passwordHash);
}

export function createRandomUniqueHash(): string {
  const current_date = new Date().valueOf().toString();
  const random = Math.random().toString();
  return createHash("sha256")
    .update(current_date + random)
    .digest("hex");
}

export function generateMd5Hash(content: string): string {
  return createHash("md5").update(content).digest("hex");
}
