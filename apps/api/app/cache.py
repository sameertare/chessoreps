import asyncio
import json
import os
from typing import Any
from urllib.parse import urlparse

REDIS_URL = os.getenv("REDIS_URL", "redis://localhost:6379/0")


def _parse_redis_url(url: str) -> tuple[str, int, bool, str | None, str | None, int]:
    parsed = urlparse(url)
    use_ssl = parsed.scheme == "rediss"
    host = parsed.hostname or "localhost"
    port = parsed.port or 6379
    username = parsed.username
    password = parsed.password
    db_index = 0
    if parsed.path and parsed.path.lstrip("/").isdigit():
        db_index = int(parsed.path.lstrip("/"))
    return (host, port, use_ssl, username, password, db_index)


def _encode_resp_command(*parts: str) -> bytes:
    chunks = [f"*{len(parts)}\r\n".encode("utf-8")]
    for part in parts:
        raw = part.encode("utf-8")
        chunks.append(f"${len(raw)}\r\n".encode("utf-8"))
        chunks.append(raw + b"\r\n")
    return b"".join(chunks)


async def _read_resp_reply(reader: asyncio.StreamReader) -> Any:
    line = await reader.readline()
    if not line or not line.endswith(b"\r\n"):
        raise EOFError("Redis closed connection or returned truncated reply")
    prefix = line[:1]
    payload = line[1:-2]

    if prefix in (b"+", b"-"):
        text = payload.decode("utf-8", errors="replace")
        if prefix == b"-":
            raise RuntimeError(text)
        return text
    if prefix == b":":
        return int(payload)
    if prefix == b"$":
        length = int(payload)
        if length == -1:
            return None
        data = await reader.readexactly(length)
        await reader.readexactly(2)
        return data.decode("utf-8", errors="replace")
    if prefix == b"*":
        count = int(payload)
        if count == -1:
            return None
        return [await _read_resp_reply(reader) for _ in range(count)]
    return None


async def _run_redis_cmd(*parts: str, timeout: float = 1.5) -> Any:
    host, port, use_ssl, username, password, db_index = _parse_redis_url(REDIS_URL)
    reader, writer = await asyncio.wait_for(
        asyncio.open_connection(host, port, ssl=use_ssl), timeout=timeout
    )
    try:
        if password:
            auth_parts = ("AUTH", username, password) if username else ("AUTH", password)
            writer.write(_encode_resp_command(*auth_parts))
            await asyncio.wait_for(writer.drain(), timeout=timeout)
            await asyncio.wait_for(_read_resp_reply(reader), timeout=timeout)
        if db_index > 0:
            writer.write(_encode_resp_command("SELECT", str(db_index)))
            await asyncio.wait_for(writer.drain(), timeout=timeout)
            await asyncio.wait_for(_read_resp_reply(reader), timeout=timeout)
        writer.write(_encode_resp_command(*parts))
        await asyncio.wait_for(writer.drain(), timeout=timeout)
        return await asyncio.wait_for(_read_resp_reply(reader), timeout=timeout)
    finally:
        writer.close()
        try:
            await writer.wait_closed()
        except Exception:
            pass


async def redis_ping() -> bool:
    try:
        return (await _run_redis_cmd("PING")) == "PONG"
    except Exception:
        return False


async def cache_get_json(key: str) -> Any | None:
    try:
        raw = await _run_redis_cmd("GET", key)
        if raw is None:
            return None
        return json.loads(raw)
    except Exception:
        return None


async def cache_set_json(key: str, value: Any, ttl_seconds: int = 300) -> bool:
    try:
        encoded = json.dumps(value)
        res = await _run_redis_cmd("SET", key, encoded, "EX", str(ttl_seconds))
        return res == "OK"
    except Exception:
        return False


async def cache_delete(key: str) -> None:
    try:
        await _run_redis_cmd("DEL", key)
    except Exception:
        pass
