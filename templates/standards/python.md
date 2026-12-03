# Python standards

The project owns this file: `hiro-harness init` created it once and never overwrites it. Edit it when the team agrees a rule.

These are the rules for the Python services in this project: FastAPI, SQLModel, uv. Ruff, the
type checker and pytest check most of them. The rest are for you and the reviewer. For
FastAPI's own API details, read the FastAPI skill installed in the project
(`.claude/skills/fastapi`).

## Tooling

| Job | Tool | Command |
|---|---|---|
| Dependencies | uv | `uv add <pkg>`, `uv add --dev <pkg>`, `uv sync` |
| Running anything | uv | `uv run <cmd>` |
| Lint | Ruff | `uv run ruff check` |
| Format | Ruff | `uv run ruff format` |
| Types | ty (mypy where the project uses it) | `uv run ty check` |
| Tests | pytest with pytest-cov | `uv run pytest` |

- uv for everything. Never `pip install`, never a hand-edited `requirements.txt`, never a
  global virtualenv. `uv.lock` is committed.
- A new dependency is a person's decision: ask first.

## Ruff

The project selects these rules in `pyproject.toml`:

```toml
[tool.ruff]
target-version = "py312"
line-length = 100

[tool.ruff.lint]
select = [
  "E", "W",  # pycodestyle
  "F",       # pyflakes
  "I",       # import order
  "B",       # bugbear
  "UP",      # pyupgrade
  "SIM",     # simplify
  "RUF",     # Ruff's own
  "ASYNC",   # blocking calls in async code
  "S",       # bandit
  "N",       # naming
  "PT",      # pytest style
  "C4",      # comprehensions
  "RET",     # returns
  "ARG",     # unused arguments
  "PL",      # pylint
]

[tool.ruff.lint.per-file-ignores]
"tests/**" = ["S101", "PLR2004"]  # assert and literal values are the point of a test
```

A project may select a subset when a rule family doesn't fit it, with the reason in a comment
beside the list.

Never `# noqa`, `# type: ignore` or `# ty: ignore`. The harness refuses them on any line you
add. A rule that fires is telling you something: fix the code. If a person has decided a line
stays as it is, the line above it records why: `# harness-allow: <reason>`.

## pytest

```toml
[tool.pytest.ini_options]
testpaths = ["tests"]
addopts = "-ra --strict-markers --strict-config --cov=app --cov-report=term-missing --cov-fail-under=80"
```

- `--strict-markers` and `--strict-config` turn a typo into an error, not a silent skip.
- `--cov-fail-under` is the coverage floor. It only rises: when coverage goes up, raise the
  floor in the same branch. Lowering it is a person's decision.

## Types

- Annotate every function: each parameter and the return type, `-> None` included.
- No `Any`. Take `object` and narrow it, or describe the shape with a model.
- Data that crosses a boundary (a request body, a response, a row, an env var) is a Pydantic
  or SQLModel model, never a bare `dict`.
- Dependencies and parameters use `Annotated`:

```python
# Bad
def list_items(
    session: Session = Depends(get_session), limit: int = Query(20, le=100)
): ...


# Good
SessionDep = Annotated[Session, Depends(get_session)]


def list_items(
    session: SessionDep, limit: Annotated[int, Query(le=100)] = 20
) -> list[ItemPublic]: ...
```

## FastAPI

- One `APIRouter` per resource, with a `prefix` and `tags`, included in `main.py`.
- The return annotation is the response model. Add `response_model=` only when it must differ
  from the annotation.
- Set the status code on the decorator when it isn't 200: `status_code=201` for a create,
  `204` for a delete.
- Errors are `HTTPException` with a stable `detail`, the same wording each time for the same
  case, so a client and a test can match it: `raise HTTPException(status_code=404, detail="Item not found")`.
- Database sessions and the current user come from dependencies, never from a global.
- Never block the event loop. A path operation that does sync work (a SQLModel session, a file
  read) is a plain `def`: FastAPI runs it in a thread pool. Use `async def` only when every
  call inside it is awaited async I/O.

```python
router = APIRouter(prefix="/items", tags=["items"])


@router.post("/", status_code=201)
def create_item(item: ItemCreate, session: SessionDep, user: CurrentUser) -> ItemPublic:
    return items_db.create(session, item, owner_id=user.id)
```

## SQLModel

- Table models are separate from API schemas. One base, then one model per use:

```python
class ItemBase(SQLModel):
    title: str = Field(max_length=200)


class Item(ItemBase, table=True):
    id: int | None = Field(default=None, primary_key=True)
    owner_id: int = Field(foreign_key="user.id")


class ItemCreate(ItemBase): ...


class ItemPublic(ItemBase):
    id: int


class ItemUpdate(SQLModel):
    title: str | None = None
```

- A route never returns a table model. It returns the `Public` schema.
- The session comes from a dependency (`SessionDep`), one per request.
- A route holds one simple query at most. When the logic grows, move it to a small function in
  the resource's data-access module and call that.
- `SQLModel.metadata.create_all` is for an early prototype only. Once the schema is shared,
  every change is an Alembic migration in the same branch. A migration on shared data needs a
  person: stop and ask.

## Tests

- Test through HTTP with FastAPI's `TestClient`, against a database made for each test:
  SQLite in memory or a temp file, swapped in with a dependency override.
- Assert the status and the exact body, as literals.
- Make the data each test needs with a small factory function, called in the test, so the
  reader sees it. Not a fixture that hides what was created.

```python
@pytest.fixture
def client() -> Iterator[TestClient]:
    engine = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
    )
    SQLModel.metadata.create_all(engine)

    def session_override() -> Iterator[Session]:
        with Session(engine) as session:
            yield session

    app.dependency_overrides[get_session] = session_override
    yield TestClient(app)
    app.dependency_overrides.clear()


def test_create_item_returns_it(client: TestClient) -> None:
    response = client.post("/items/", json={"title": "Lamp"})
    assert response.status_code == 201
    assert response.json() == {"id": 1, "title": "Lamp"}


def test_create_item_without_title_is_422(client: TestClient) -> None:
    response = client.post("/items/", json={})
    assert response.status_code == 422
```

## Settings

- Configuration is a `pydantic-settings` `BaseSettings` class read from env vars, created once.
- No secret in code, in a default value or in a committed `.env`. A committed `.env.example`
  lists the names with safe values.

## Naming and functions

- `snake_case` for functions and variables, `PascalCase` for classes. Names are short and
  specific: `unpaid_invoices`, not `data`.
- A function does one thing. Prefer early returns to nested `if`.
- No comment that restates the code. A comment says why, when the code can't.
