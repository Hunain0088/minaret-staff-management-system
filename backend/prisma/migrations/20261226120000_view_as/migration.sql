-- A Super Administrator looking at another account. The session still belongs to the administrator.
ALTER TABLE "Session" ADD COLUMN "viewAsUserId" UUID REFERENCES "User"("id");
