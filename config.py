"""Application configuration for the College Bus Crowd Prediction System."""

import os
from pathlib import Path
from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent

# Load environment variables from .env if present
load_dotenv(BASE_DIR / ".env")


class Config:
    """Base configuration class supporting Supabase PostgreSQL (primary) and SQLite fallback."""

    APP_NAME = "College Bus Crowd Prediction System"
    TAGLINE = "Travel Smarter. Know Your Bus Before You Board."

    SECRET_KEY = os.environ.get("SECRET_KEY") or os.urandom(32).hex()

    # Primary PostgreSQL connection URI (e.g., Supabase Session Pooler via .env)
    DATABASE_URL = os.environ.get("DATABASE_URL", "").strip()

    # Local SQLite fallback path (preserved as offline backup & unit-test backend)
    DATABASE_PATH = str(
        (BASE_DIR / os.environ.get("DATABASE_PATH", "database/database.db")).resolve()
        if not os.path.isabs(os.environ.get("DATABASE_PATH", "database/database.db"))
        else Path(os.environ.get("DATABASE_PATH"))
    )

    UPLOAD_FOLDER = str((BASE_DIR / "uploads").resolve())
    SAMPLE_DATA_FOLDER = str((BASE_DIR / "sample_data").resolve())

    MAX_CONTENT_LENGTH = 5 * 1024 * 1024  # 5 MB CSV upload limit
    ALLOWED_EXTENSIONS = {"csv"}

    SESSION_COOKIE_HTTPONLY = True
    SESSION_COOKIE_SAMESITE = "Lax"
    SESSION_COOKIE_SECURE = os.environ.get("SESSION_COOKIE_SECURE", "False").lower() == "true"

    HOST = os.environ.get("HOST", "127.0.0.1")
    PORT = int(os.environ.get("PORT", 5000))
    DEBUG = os.environ.get("FLASK_DEBUG", "False").lower() == "true"


class TestConfig(Config):
    """Testing configuration isolated from live production/Supabase databases by default."""

    TESTING = True
    SECRET_KEY = "test-secret-key-for-automated-suite"
    DATABASE_URL = ""
