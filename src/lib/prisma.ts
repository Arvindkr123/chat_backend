
import "dotenv/config";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client.js";

// 1. Read the database URL from .env
const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error("DATABASE_URL is missing in .env");
}

// 2. Create the PostgreSQL adapter
const adapter = new PrismaPg({
  connectionString,
});

// 3. Create Prisma client
export const prisma = new PrismaClient({
  adapter,
});
