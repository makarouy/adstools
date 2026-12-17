// Re-export the generated Prisma client together with its model and enum types
// (WorkspaceRole, Provider, PostStatus, …) so API and worker share one source.
export * from "@prisma/client";
export { PrismaClient } from "@prisma/client";
