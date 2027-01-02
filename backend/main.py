from __future__ import annotations

import os
from typing import Any, Literal

from dotenv import load_dotenv
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

load_dotenv()

from modules.agriculture import agriculture_chat
from modules.auth_manager import authenticate_user, register_user
from modules.claim_extractor import extract_factual_claims
from modules.database_manager import get_verification_history, save_verification
from modules.llm import generate_ai_answer
from modules.llm_comparison import generate_llama_answer, generate_openai_answer
from modules.nli_detector import analyze_evidence_nli
from modules.pdf_reader import extract_multiple_pdfs
from modules.score import count_statuses, get_trust_level
from modules.trust_score_v2 import calculate_trust_score_v2
from modules.supabase_manager import create_authenticated_client
from modules.verifier import verify_all_claims
from modules.web_retriever import TRUSTED_DOMAIN_GROUPS, search_web_evidence

app = FastAPI(
    title="TrustGuard AI API",
    version="2.0.0",
    description="React + FastAPI API for the existing TrustGuard AI verification engine.",
)

origins = [
    item.strip()
    for item in os.getenv("CORS_ORIGINS", "http://localhost:5173").split(",")
    if item.strip()
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class RegisterPayload(BaseModel):
    username: str = Field(min_length=3, max_length=30)
    email: str
    password: str = Field(min_length=8)
    confirm_password: str = Field(min_length=8)


class LoginPayload(BaseModel):
    email: str
    password: str


class VerifyPayload(BaseModel):
    question: str = Field(min_length=3, max_length=5000)
    answer: str | None = None
    use_web: bool = True
    compare_models: bool = True
    domain_group: str = "No domain filter"
    minimum_relevance: float = Field(default=0.35, ge=0, le=1)
    run_nli: bool = False


def get_session(
    authorization: str | None = Header(default=None),
    x_refresh_token: str | None = Header(default=None),
):
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(status_code=401, detail="Please sign in to continue.")
    access_token = authorization.split(" ", 1)[1].strip()
    if not access_token or not x_refresh_token:
        raise HTTPException(status_code=401, detail="Your session has expired. Please sign in again.")
    try:
        client = create_authenticated_client(access_token, x_refresh_token)
        user_response = client.auth.get_user()
        user = user_response.user
        if user is None:
            raise ValueError("No authenticated user returned.")
        return {
            "client": client,
            "user_id": str(user.id),
            "email": user.email or "",
            "access_token": access_token,
            "refresh_token": x_refresh_token,
        }
    except Exception:
        raise HTTPException(status_code=401, detail="Invalid or expired Supabase session.")


def build_model_comparison(question: str, gemini_answer: str) -> list[dict[str, str]]:
    """Run Gemini, Llama and OpenAI independently; one provider failure won't stop others."""
    models = [{
        "provider": "Gemini",
        "model": os.getenv("GEMINI_MODEL_NAME", "gemini-3.5-flash-lite"),
        "status": "success",
        "answer": gemini_answer,
    }]
    providers = [
        ("Llama", os.getenv("GROQ_MODEL_NAME", "llama-3.3-70b-versatile"), generate_llama_answer),
        ("OpenAI GPT", os.getenv("OPENAI_MODEL_NAME", "gpt-4o-mini"), generate_openai_answer),
    ]
    for name, model_name, generate in providers:
        try:
            models.append({"provider": name, "model": model_name, "status": "success", "answer": generate(question)})
        except Exception as error:
            models.append({
                "provider": name,
                "model": model_name,
                "status": "unavailable",
                "answer": "",
                "error": str(error)[:240],
            })
    return models


@app.get("/api/health")
def health():
    return {"status": "ok", "service": "TrustGuard AI API", "version": "2.0.0"}


@app.post("/api/auth/register")
def register(payload: RegisterPayload):
    success, message = register_user(
        payload.username, payload.email, payload.password, payload.confirm_password
    )
    if not success:
        raise HTTPException(status_code=400, detail=message)
    return {"success": True, "message": message}


@app.post("/api/auth/login")
def login(payload: LoginPayload):
    session = authenticate_user(payload.email, payload.password)
    if not session:
        raise HTTPException(status_code=401, detail="Invalid email or password, or email confirmation is pending.")
    return {
        "user": {
            "id": session["id"],
            "username": session["username"],
            "email": session["email"],
            "role": session["role"],
        },
        "session": {
            "access_token": session["access_token"],
            "refresh_token": session["refresh_token"],
        },
    }


@app.get("/api/auth/me")
def me(session: dict[str, Any] = Depends(get_session)):
    profile_response = (
        session["client"].table("profiles")
        .select("username, role, created_at")
        .eq("id", session["user_id"]).limit(1).execute()
    )
    profile = profile_response.data[0] if profile_response.data else {}
    return {
        "id": session["user_id"],
        "email": session["email"],
        "username": profile.get("username", "User"),
        "role": profile.get("role", "user"),
    }


@app.post("/api/verify")
def verify(payload: VerifyPayload, session: dict[str, Any] = Depends(get_session)):
    question = payload.question.strip()
    if not question:
        raise HTTPException(status_code=400, detail="Enter a question to verify.")

    try:
        answer = payload.answer.strip() if payload.answer else generate_ai_answer(question)
        model_comparison = build_model_comparison(
            question, generate_ai_answer(question) if payload.answer else answer
        ) if payload.compare_models else []
        if not answer:
            raise ValueError("The AI answer is empty.")

        claims = extract_factual_claims(answer)
        if not claims:
            raise ValueError("No factual claims could be extracted from this answer.")

        claim_items = []
        for claim in claims[:10]:
            evidence = []
            if payload.use_web:
                evidence = search_web_evidence(
                    claim,
                    max_results=5,
                    domain_group=payload.domain_group if payload.domain_group in TRUSTED_DOMAIN_GROUPS else "No domain filter",
                    minimum_score=payload.minimum_relevance,
                )
            claim_items.append({"claim": claim, "evidence": evidence})

        results = verify_all_claims(claim_items)
        for index, result in enumerate(results):
            result["claim"] = claim_items[index]["claim"]
            result["evidence"] = claim_items[index]["evidence"]
            if payload.run_nli and result["evidence"]:
                result["evidence"] = analyze_evidence_nli(
                    result["claim"], result["evidence"]
                )

        metrics = calculate_trust_score_v2(results)
        score = round(float(metrics.get("final_score", 0)))
        statuses = count_statuses(results)
        report = {
            "question": question,
            "original_ai_answer": answer,
            "final_verified_response": answer,
            "verification_results": results,
            "overall_trust_score": score,
            "trust_level": get_trust_level(score),
            "trust_metrics": metrics,
            "status_counts": statuses,
            "document_name": "Web evidence" if payload.use_web else "No document",
            "model_comparison": model_comparison,
        }

        saved_id = save_verification(
            report_data=report,
            user_id=session["user_id"],
            access_token=session["access_token"],
            refresh_token=session["refresh_token"],
        )
        return {"id": saved_id, **report}
    except HTTPException:
        raise
    except Exception as error:
        raise HTTPException(status_code=500, detail=f"Verification failed: {error}")


@app.post("/api/verify/pdf")
async def verify_pdf(
    question: str = Form(...),
    files: list[UploadFile] = File(...),
    run_nli: bool = Form(False),
    compare_models: bool = Form(True),
    session: dict[str, Any] = Depends(get_session),
):
    if not question.strip():
        raise HTTPException(status_code=400, detail="Enter a question to verify.")
    if not files:
        raise HTTPException(status_code=400, detail="Upload at least one PDF.")
    try:
        import io
        uploaded = []
        for item in files:
            filename = item.filename or "uploaded_document.pdf"
            if item.content_type != "application/pdf" and not filename.lower().endswith(".pdf"):
                raise HTTPException(status_code=400, detail=f"{filename} is not a PDF.")
            raw = await item.read()
            if len(raw) > 15 * 1024 * 1024:
                raise HTTPException(status_code=413, detail="Each PDF must be 15 MB or smaller.")
            stream = io.BytesIO(raw)
            stream.name = filename
            uploaded.append(stream)
        # Reuse the existing PDF reader without changing its interface.
        page_records, page_count = extract_multiple_pdfs(uploaded)
        from modules.evidence_retriever import build_evidence_index, search_evidence
        chunks, index = build_evidence_index(page_records)
        answer = generate_ai_answer(question.strip())
        model_comparison = build_model_comparison(question.strip(), answer) if compare_models else []
        claims = extract_factual_claims(answer)
        claim_items = []
        for claim in claims[:10]:
            evidence = search_evidence(claim, chunks, index, top_k=5) if index else []
            claim_items.append({"claim": claim, "evidence": evidence})
        results = verify_all_claims(claim_items)
        for i, result in enumerate(results):
            result["claim"] = claim_items[i]["claim"]
            result["evidence"] = claim_items[i]["evidence"]
            if run_nli and result["evidence"]:
                result["evidence"] = analyze_evidence_nli(result["claim"], result["evidence"])
        metrics = calculate_trust_score_v2(results)
        score = round(float(metrics.get("final_score", 0)))
        report = {
            "question": question.strip(),
            "original_ai_answer": answer,
            "final_verified_response": answer,
            "verification_results": results,
            "overall_trust_score": score,
            "trust_level": get_trust_level(score),
            "trust_metrics": metrics,
            "status_counts": count_statuses(results),
            "document_name": ", ".join(item.name for item in uploaded),
            "total_pages": page_count,
            "model_comparison": model_comparison,
        }
        saved_id = save_verification(report, session["user_id"], session["access_token"], session["refresh_token"])
        return {"id": saved_id, **report}
    except HTTPException:
        raise
    except Exception as error:
        raise HTTPException(status_code=500, detail=f"PDF verification failed: {error}")


@app.get("/api/history")
def history(limit: int = 50, session: dict[str, Any] = Depends(get_session)):
    try:
        records = get_verification_history(
            session["user_id"], session["access_token"], session["refresh_token"], limit
        )
        return {"items": records}
    except Exception as error:
        raise HTTPException(status_code=500, detail=f"Unable to load history: {error}")



class AgricultureMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(max_length=5000)


class AgriculturePayload(BaseModel):
    question: str = Field(min_length=1, max_length=3000)
    history: list[AgricultureMessage] = Field(default_factory=list, max_length=8)
    language: Literal["English", "Marathi", "Hindi"] = "Marathi"
    provider: Literal["Auto", "Gemini", "Llama", "OpenAI GPT"] = "Auto"
    location: str = Field(default="", max_length=100)
    state: str = Field(default="", max_length=80)
    district: str = Field(default="", max_length=80)
    commodity: str = Field(default="", max_length=80)
    sources: list[Literal["weather", "climate", "market"]] = Field(default_factory=list, max_length=3)
    photo: str | None = Field(default=None, max_length=5_600_000)


@app.post("/api/agriculture/chat")
def agri_chat(payload: AgriculturePayload, session: dict[str, Any] = Depends(get_session)):
    if not payload.question.strip():
        raise HTTPException(status_code=400, detail="Enter an agriculture question.")
    try:
        return agriculture_chat(payload.question.strip(), [m.model_dump() for m in payload.history],
            payload.language, payload.provider, payload.location, payload.state, payload.district,
            payload.commodity, payload.sources, payload.photo)
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))



# ESP32-CAM uses the same authenticated workspace as the agriculture chatbot.
from modules.esp32_camera import (
    CameraBusyError, CameraCaptureError, CameraConfigError, camera_config, scan_plant,
)


class CameraScanPayload(BaseModel):
    crop: str = Field(default="", max_length=100)
    language: Literal["English", "Marathi", "Hindi"] = "Marathi"


@app.get("/api/esp32/config")
def get_camera_config(session: dict[str, Any] = Depends(get_session)):
    return camera_config()


@app.post("/api/esp32/scan")
def esp32_scan(payload: CameraScanPayload, session: dict[str, Any] = Depends(get_session)):
    try:
        return scan_plant(payload.crop.strip(), payload.language)
    except CameraConfigError as error:
        raise HTTPException(status_code=503, detail=str(error))
    except CameraBusyError as error:
        raise HTTPException(status_code=409, detail=str(error))
    except CameraCaptureError as error:
        raise HTTPException(status_code=502, detail=str(error))


# Motor controller is a separate, explicitly authorized local device.
from modules.robot_control import (
    RobotBusyError, RobotConfigError, RobotConnectionError, request_robot, robot_config,
)


class RobotCommandPayload(BaseModel):
    direction: Literal["forward", "backward", "left", "right", "stop", "auto_start", "auto_keepalive"]
    speed: int = Field(default=0, ge=0, le=65, strict=True)
    sequence: int = Field(gt=0, strict=True)


@app.get("/api/robot/config")
def get_robot_config(session: dict[str, Any] = Depends(get_session)):
    return robot_config(session["email"])


def robot_request(session: dict[str, Any], direction: str | None = None, speed: int = 0, sequence: int | None = None):
    try:
        return request_robot(session["email"], direction, speed, sequence)
    except RobotConfigError as error:
        raise HTTPException(status_code=503, detail=str(error))
    except PermissionError as error:
        raise HTTPException(status_code=403, detail=str(error))
    except RobotBusyError as error:
        raise HTTPException(status_code=409, detail=str(error))
    except RobotConnectionError as error:
        raise HTTPException(status_code=502, detail=str(error))
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))


@app.get("/api/robot/status")
def robot_status(session: dict[str, Any] = Depends(get_session)):
    return robot_request(session)


@app.post("/api/robot/command")
def robot_command(payload: RobotCommandPayload, session: dict[str, Any] = Depends(get_session)):
    return robot_request(session, payload.direction, payload.speed, payload.sequence)


from modules.robot_sensors import request_sensors


class ServoPayload(BaseModel):
    device: Literal["camera", "probe"]
    value: int = Field(ge=0, le=180, strict=True)
    sequence: int = Field(gt=0, strict=True)


def sensor_request(session: dict[str, Any], device: str | None = None, value: int | None = None, sequence: int | None = None):
    try:
        return request_sensors(session["email"], device, value, sequence)
    except RobotConfigError as error:
        raise HTTPException(status_code=503, detail=str(error))
    except PermissionError as error:
        raise HTTPException(status_code=403, detail=str(error))
    except RobotBusyError as error:
        raise HTTPException(status_code=409, detail=str(error))
    except RobotConnectionError as error:
        raise HTTPException(status_code=502, detail=str(error))
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))


@app.get("/api/robot/sensors")
def get_robot_sensors(session: dict[str, Any] = Depends(get_session)):
    return sensor_request(session)


@app.post("/api/robot/servo")
def set_robot_servo(payload: ServoPayload, session: dict[str, Any] = Depends(get_session)):
    return sensor_request(session, payload.device, payload.value, payload.sequence)
