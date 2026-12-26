---
name: python-fastapi-expert
description: Best practices, architecture standards, async workflows, Pydantic schemas, database integration, testing, and debugging for Python and FastAPI backends.
---

# Python & FastAPI Expert Skill

This skill defines the technical standards for developing robust, scalable, async-first Python backend services and APIs using FastAPI.

---

## 1. Project Architecture & Code Organization

```
backend/
├── app/
│   ├── api/             # API routes and endpoints (v1/ router)
│   ├── core/            # Config, security, database initialization
│   ├── models/          # SQLAlchemy / SQLModel database entities
│   ├── schemas/         # Pydantic request/response schemas
│   ├── services/        # Business logic and external service clients
│   └── main.py          # FastAPI application factory & lifespan
├── tests/               # Pytest suite
└── requirements.txt     # Dependency management
```

---

## 2. FastAPI Standards & Async Patterns

### Endpoint Conventions
- Always declare endpoints with explicit type annotations and standard Pydantic response models:
  ```python
  @router.post("/tasks", response_model=TaskResponse, status_code=status.HTTP_201_CREATED)
  async def create_task(
      payload: TaskCreate,
      db: AsyncSession = Depends(get_db_session)
  ) -> TaskResponse:
      return await task_service.create(db, payload)
  ```
- Use `async def` for I/O bound endpoints (database calls, HTTP requests, AI API calls).
- Use `def` (sync) only when executing synchronous blocking libraries, allowing FastAPI to execute them in a thread pool automatically. Avoid calling blocking I/O inside `async def`!

### Lifespan & Dependency Injection
- Use `asynccontextmanager` for application lifespan management (startup database connections, closing HTTP sessions).
- Inject database sessions, current user authentication, and service clients via `Depends()`.

---

## 3. Data Validation & Pydantic v2

- Use Pydantic v2 `BaseModel` with strict type hints and field validations.
- Use `ConfigDict(from_attributes=True)` for ORM compatibility.
- Leverage Pydantic custom validators (`@field_validator`) for business logic sanity checks.

---

## 4. Testing, Debugging & Refactoring

- **Pytest**: Write async test cases using `pytest-asyncio` and `httpx.AsyncClient`.
- **Database Fixtures**: Use clean rollback transactions or SQLite in-memory databases for unit testing.
- **Logging**: Use standard `logging` or `structlog` with JSON formatting for operational trace logs. Never use raw `print()` statements in production code.
- **Code Quality**: Enforce `ruff` for linting/formatting and `mypy` for static type checking.
