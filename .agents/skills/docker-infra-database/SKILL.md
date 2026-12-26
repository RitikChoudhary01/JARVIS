---
name: docker-infra-database
description: Guidelines for managing Docker containers, Docker Compose multi-service stacks, PostgreSQL/Supabase database setup, Redis caching, backup/restore procedures, and log auditing.
---

# Docker, Infrastructure & Database Skill

This skill provides operational standards for containerization, database management, caching layers, container health checks, and log diagnostics.

---

## 1. Docker & Docker Compose Standards

### Container Best Practices
- **Multi-Stage Builds**: Use multi-stage Dockerfiles to keep production image sizes lightweight.
- **Non-Root Execution**: Run applications as unprivileged users (`USER appuser`).
- **Health Checks**: Include explicit `HEALTHCHECK` definitions in Dockerfiles and `docker-compose.yml`.

### Docker Compose Architecture
```yaml
version: '3.8'

services:
  backend:
    build: .
    ports:
      - "8000:8000"
    environment:
      - DATABASE_URL=postgresql+asyncpg://postgres:postgres@db:5432/jarvis
      - REDIS_URL=redis://redis:6379/0
    depends_on:
      db:
        condition: service_healthy
      redis:
        condition: service_healthy

  db:
    image: postgres:16-alpine
    volumes:
      - postgres_data:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U postgres"]
      interval: 5s
      timeout: 5s
      retries: 5

  redis:
    image: redis:7-alpine
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 5s
      timeout: 5s
      retries: 5

volumes:
  postgres_data:
```

---

## 2. PostgreSQL & Supabase Database Management

- **Migrations**: Use Alembic (for Python/SQLAlchemy) or Prisma/Supabase CLI for version-controlled schema migrations. Never modify production tables manually.
- **Vector Search (pgvector)**: Enable `CREATE EXTENSION IF NOT EXISTS vector;` for high-performance vector embedding storage and similarity queries (`cosine`, `L2`).
- **Connection Pooling**: Use PgBouncer or SQLAlchemy async pool settings to manage connection limits efficiently.

---

## 3. Redis Caching & Message Queue

- Use Redis for session state, fast key-value caching, rate limiting, and pub/sub message brokering.
- Define explicit TTL (Time-To-Live) expiration on all cached keys to prevent memory overflow.

---

## 4. Maintenance, Backup & Log Analysis

- **Backups**: Schedule automated `pg_dump` snapshot backups stored in encrypted offsite or local volume storage.
- **Log Diagnostics**: Use `docker compose logs -f --tail=100 <service>` to monitor real-time errors and trace connection issues.
