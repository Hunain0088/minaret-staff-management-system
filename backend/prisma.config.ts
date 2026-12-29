import 'dotenv/config';
import { defineConfig } from 'prisma/config';

// Migrations run as the database owner. The running application uses the restricted msms_app role.
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env.DATABASE_ADMIN_URL ?? 'postgresql://unset' },
});
