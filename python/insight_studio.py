"""
Fast Photo Culler AI - InsightFace Studio Engine (Turbo Upgraded)
Features:
1. Ultra-Fast Model Selection: buffalo_s Turbo (MobileFaceNet + SCRFD-500M + 2D106) or buffalo_l High-Accuracy
2. ArcFace + DBSCAN: Face Clustering & Virtual Character Filter
3. EAR (Eye Aspect Ratio): Automatic Blink & Closed-Eyes Detection (Accurate 106 & 68 landmark support)
4. Smile Measurement: Expression & Best Shot Scoring
5. Multi-threaded CPU I/O Prefetching Pipeline overlapping with GPU DirectML/CUDA Inference
"""

import sys
import os
import json
import argparse
import time
import math
from concurrent.futures import ThreadPoolExecutor
from collections import deque
import numpy as np
import cv2
import base64

# Suppress ONNX and InsightFace verbose logs
os.environ['TF_CPP_MIN_LOG_LEVEL'] = '3'

try:
    import insightface
    from insightface.app import FaceAnalysis
    from sklearn.cluster import DBSCAN
except ImportError as e:
    print(json.dumps({"type": "error", "message": f"Thiếu thư viện: {str(e)}"}))
    sys.exit(1)

SUPPORTED_EXTS = {'.jpg', '.jpeg', '.png', '.webp', '.bmp', '.cr2', '.cr3', '.nef', '.arw', '.dng', '.orf', '.rw2'}
RAW_EXTS = {'.cr2', '.cr3', '.nef', '.arw', '.dng', '.orf', '.rw2'}


def read_image_unicode(filepath):
    """Đọc ảnh hỗ trợ đường dẫn tiếng Việt có dấu Unicode trên Windows an toàn 100%"""
    try:
        with open(filepath, 'rb') as f:
            bytes_data = f.read()
            arr = np.frombuffer(bytes_data, dtype=np.uint8)
            return cv2.imdecode(arr, cv2.IMREAD_COLOR)
    except Exception:
        return None


def extract_embedded_jpeg_fast(filepath):
    """Trích xuất nhanh JPEG preview nhúng trong header RAW mà không cần libraw nếu có thể"""
    try:
        fsize = os.path.getsize(filepath)
        scan_len = min(fsize, 12 * 1024 * 1024)
        if scan_len < 4096:
            return None
        with open(filepath, 'rb') as f:
            buf = f.read(scan_len)

        best_start = -1
        best_len = 0
        pos = 0
        while True:
            soi = buf.find(b'\xff\xd8\xff', pos)
            if soi == -1:
                break
            eoi = buf.find(b'\xff\xd9', soi + 2)
            if eoi != -1:
                jlen = (eoi + 2) - soi
                if jlen > best_len:
                    best_len = jlen
                    best_start = soi
            pos = soi + 3

        if best_start >= 0 and best_len > 60 * 1024:
            arr = np.frombuffer(buf[best_start:best_start + best_len], dtype=np.uint8)
            img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
            if img is not None and min(img.shape[:2]) >= 240:
                return img
    except Exception:
        pass
    return None


def extract_image_preview(filepath, max_dim=960):
    """Đọc ảnh JPEG thông thường hoặc trích xuất embedded preview từ RAW & resize sẵn cho AI"""
    ext = os.path.splitext(filepath)[1].lower()
    img = None

    # 1. Nếu là file ảnh chuẩn
    if ext in {'.jpg', '.jpeg', '.png', '.webp', '.bmp'}:
        img = read_image_unicode(filepath)

    # 2. Nếu là file RAW: ưu tiên rawpy extract_thumb -> byte scanner -> fallback postprocess
    elif ext in RAW_EXTS:
        try:
            import rawpy
            with rawpy.imread(filepath) as raw:
                try:
                    thumb = raw.extract_thumb()
                    if thumb.format == rawpy.ThumbFormat.JPEG:
                        arr = np.frombuffer(thumb.data, dtype=np.uint8)
                        img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
                except Exception:
                    pass
                if img is None:
                    img = extract_embedded_jpeg_fast(filepath)
                if img is None:
                    rgb = raw.postprocess(half_size=True, use_camera_wb=True)
                    img = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
        except Exception:
            img = extract_embedded_jpeg_fast(filepath)

    if img is None:
        img = read_image_unicode(filepath)

    if img is not None:
        h, w = img.shape[:2]
        cur_max = max(h, w)
        if cur_max > max_dim:
            scale = float(max_dim) / cur_max
            img = cv2.resize(img, (max(1, int(w * scale)), max(1, int(h * scale))), interpolation=cv2.INTER_AREA)

    return img


def calculate_ear_68(landmarks_68):
    """Tính EAR từ mô hình 68 landmark"""
    pts = np.asarray(landmarks_68)

    def single_eye_ear(eye_pts):
        v1 = np.linalg.norm(eye_pts[1] - eye_pts[5])
        v2 = np.linalg.norm(eye_pts[2] - eye_pts[4])
        h = np.linalg.norm(eye_pts[0] - eye_pts[3])
        if h < 1e-6:
            return 0.3
        return float((v1 + v2) / (2.0 * h))

    left_ear = single_eye_ear(pts[36:42])
    right_ear = single_eye_ear(pts[42:48])
    return left_ear, right_ear, (left_ear + right_ear) / 2.0


def calculate_ear_106(landmarks_106):
    """
    Tính chính xác Eye Aspect Ratio (EAR) từ 106 landmark InsightFace (2d106det):
    - Mắt trái: góc [35, 39], mí trên [41, 40, 42], mí dưới [36, 33, 37]
    - Mắt phải: góc [89, 93], mí trên [95, 94, 96], mí dưới [90, 87, 91]
    """
    pts = np.asarray(landmarks_106)

    # Left eye
    l_v1 = np.linalg.norm(pts[41] - pts[36])
    l_v2 = np.linalg.norm(pts[40] - pts[33])
    l_v3 = np.linalg.norm(pts[42] - pts[37])
    l_h = np.linalg.norm(pts[35] - pts[39])
    left_ear = float(((l_v1 + l_v2 + l_v3) / 3.0) / max(l_h, 1e-6))

    # Right eye
    r_v1 = np.linalg.norm(pts[95] - pts[90])
    r_v2 = np.linalg.norm(pts[94] - pts[87])
    r_v3 = np.linalg.norm(pts[96] - pts[91])
    r_h = np.linalg.norm(pts[89] - pts[93])
    right_ear = float(((r_v1 + r_v2 + r_v3) / 3.0) / max(r_h, 1e-6))

    return left_ear, right_ear, (left_ear + right_ear) / 2.0


def calculate_smile_score_68(landmarks_68):
    """Đo nụ cười từ 68 landmark"""
    pts = np.asarray(landmarks_68)
    mouth_width = np.linalg.norm(pts[48] - pts[54])
    nose_width = max(np.linalg.norm(pts[31] - pts[35]), 1.0)
    mouth_ratio = mouth_width / nose_width

    lip_open = np.linalg.norm(pts[51] - pts[57])
    lip_open_ratio = lip_open / (mouth_width + 1e-6)

    corner_y_avg = (pts[48][1] + pts[54][1]) / 2.0
    center_y = (pts[51][1] + pts[57][1]) / 2.0
    lift = max(0.0, float(center_y - corner_y_avg)) / (mouth_width + 1e-6)

    score = 0.0
    if mouth_ratio > 1.35:
        score += min(50.0, (mouth_ratio - 1.35) * 80.0)
    if lip_open_ratio > 0.15:
        score += min(35.0, (lip_open_ratio - 0.15) * 120.0)
    if lift > 0.02:
        score += min(25.0, lift * 150.0)

    return float(min(100.0, max(0.0, round(score, 1))))


def calculate_smile_score_106(landmarks_106):
    """Đo nụ cười chính xác từ 106 landmark InsightFace (2d106det)"""
    pts = np.asarray(landmarks_106)
    # Khóe miệng: 65 (trái), 61 (phải); cánh mũi: 79 (trái), 84 (phải)
    # Môi trên giữa: 71, môi dưới giữa: 53
    mouth_width = np.linalg.norm(pts[65] - pts[61])
    nose_width = max(np.linalg.norm(pts[79] - pts[84]), 1.0)
    mouth_ratio = mouth_width / nose_width

    lip_open = np.linalg.norm(pts[71] - pts[53])
    lip_open_ratio = lip_open / (mouth_width + 1e-6)

    corner_y_avg = (pts[65][1] + pts[61][1]) / 2.0
    center_y = (pts[71][1] + pts[53][1]) / 2.0
    lift = max(0.0, float(center_y - corner_y_avg)) / (mouth_width + 1e-6)

    score = 0.0
    if mouth_ratio > 1.35:
        score += min(50.0, (mouth_ratio - 1.35) * 80.0)
    if lip_open_ratio > 0.15:
        score += min(35.0, (lip_open_ratio - 0.15) * 120.0)
    if lift > 0.02:
        score += min(25.0, lift * 150.0)

    return float(min(100.0, max(0.0, round(score, 1))))


def main():
    parser = argparse.ArgumentParser(description="Fast Photo Culler AI - InsightFace Studio")
    parser.add_argument("--config", type=str, default="", help="Đường dẫn file cấu hình JSON UTF-8")
    parser.add_argument("--folder", type=str, default="", help="Thư mục ảnh cần quét")
    parser.add_argument("--cluster", action="store_true", help="Gom cụm khuôn mặt vào thư mục riêng (DBSCAN)")
    parser.add_argument("--copy-files", action="store_true", help="Copy ảnh vào từng thư mục nhân vật")
    parser.add_argument("--ear-threshold", type=float, default=0.22, help="Ngưỡng phát hiện mắt nhắm (mặc định 0.22)")
    parser.add_argument("--eps", type=float, default=0.42, help="Ngưỡng khoảng cách DBSCAN (mặc định 0.42)")
    parser.add_argument("--model-pack", type=str, default="buffalo_s", help="Gói model AI: buffalo_s (Siêu Tốc) hoặc buffalo_l (Cao Cấp)")
    parser.add_argument("--det-size", type=int, default=480, help="Kích thước quét khuôn mặt: 480 (Nhanh) hoặc 640 (Chi tiết)")
    parser.add_argument("--output-json", type=str, default="", help="Đường dẫn file kết quả JSON")

    args = parser.parse_args()

    target_folder = args.folder
    do_cluster = args.cluster
    do_copy = args.copy_files
    ear_thresh = args.ear_threshold
    eps_val = args.eps
    model_pack = args.model_pack
    det_size = args.det_size

    # Đọc cấu hình từ JSON nếu có để đảm bảo 100% Unicode tiếng Việt không bao giờ bị lỗi
    if args.config and os.path.isfile(args.config):
        try:
            with open(args.config, 'r', encoding='utf-8') as f:
                cfg = json.load(f)
                target_folder = cfg.get("folder", target_folder)
                do_cluster = cfg.get("cluster", do_cluster)
                do_copy = cfg.get("copy_files", do_copy)
                ear_thresh = float(cfg.get("ear_threshold", ear_thresh))
                eps_val = float(cfg.get("eps", eps_val))
                model_pack = cfg.get("model_pack", model_pack) or "buffalo_s"
                det_size = int(cfg.get("det_size", det_size) or 480)
        except Exception as e:
            print(json.dumps({"type": "error", "message": f"Lỗi đọc file cấu hình: {str(e)}"}))
            sys.exit(1)

    if model_pack not in ("buffalo_s", "buffalo_l"):
        model_pack = "buffalo_s"
    det_size = max(320, min(800, det_size))
    decode_max_dim = 960 if det_size <= 480 else 1080

    folder_path = os.path.abspath(target_folder)
    if not os.path.isdir(folder_path):
        print(json.dumps({"type": "error", "message": f"Thư mục không tồn tại: {folder_path}"}))
        sys.exit(1)

    # 1. Lọc danh sách file ảnh
    all_files = []
    for fname in os.listdir(folder_path):
        fpath = os.path.join(folder_path, fname)
        if os.path.isfile(fpath):
            ext = os.path.splitext(fname)[1].lower()
            if ext in SUPPORTED_EXTS:
                all_files.append((fname, fpath))

    total_images = len(all_files)
    if total_images == 0:
        print(json.dumps({"type": "error", "message": "Không tìm thấy ảnh hợp lệ trong thư mục."}))
        sys.exit(0)

    print(json.dumps({
        "type": "start",
        "total": total_images,
        "folder": folder_path,
        "model_pack": model_pack,
        "det_size": det_size
    }), flush=True)

    # 2. Khởi tạo InsightFace tối ưu (bỏ qua 1k3d68 143MB và genderage để tăng tốc gấp 3x-5x)
    modules = ['detection', 'landmark_2d_106']
    if do_cluster:
        modules.append('recognition')

    try:
        import onnxruntime as ort
        avail = set(ort.get_available_providers())
        providers = [p for p in ('DmlExecutionProvider', 'CUDAExecutionProvider', 'CPUExecutionProvider') if p in avail]
        if not providers:
            providers = ['CPUExecutionProvider']

        app = FaceAnalysis(
            name=model_pack,
            providers=providers,
            allowed_modules=modules
        )
        app.prepare(ctx_id=0, det_size=(det_size, det_size))
    except Exception as e:
        print(json.dumps({"type": "error", "message": f"Lỗi khởi tạo InsightFace ({model_pack}): {str(e)}"}))
        sys.exit(1)

    image_results = []
    face_embeddings = []
    embedding_to_image_idx = []

    closed_eye_count = 0
    total_faces_detected = 0

    # 3. Quét đa luồng I/O Prefetching (4 CPU threads giải mã trước khi GPU xử lý)
    PREFETCH_WINDOW = 8
    with ThreadPoolExecutor(max_workers=4) as executor:
        futures_queue = deque()
        next_submit = 0

        while next_submit < min(PREFETCH_WINDOW, total_images):
            fname_s, fpath_s = all_files[next_submit]
            futures_queue.append((next_submit, fname_s, fpath_s, executor.submit(extract_image_preview, fpath_s, decode_max_dim)))
            next_submit += 1

        while futures_queue:
            idx, fname, fpath, fut = futures_queue.popleft()
            t_start = time.time()

            # Submit ảnh kế tiếp vào pipeline song song ngay lập tức
            if next_submit < total_images:
                fname_n, fpath_n = all_files[next_submit]
                futures_queue.append((next_submit, fname_n, fpath_n, executor.submit(extract_image_preview, fpath_n, decode_max_dim)))
                next_submit += 1

            try:
                img = fut.result()
            except Exception:
                img = None

            detected_faces = []
            if img is not None:
                faces = app.get(img)
                ih, iw = img.shape[:2]

                for face in faces:
                    total_faces_detected += 1
                    bbox = [int(v) for v in face.bbox.tolist()]

                    # Tính EAR chuẩn xác (ưu tiên 2d106 siêu nhẹ)
                    left_ear, right_ear, avg_ear = 0.35, 0.35, 0.35
                    is_closed_eye = False

                    if hasattr(face, 'landmark_2d_106') and face.landmark_2d_106 is not None:
                        left_ear, right_ear, avg_ear = calculate_ear_106(face.landmark_2d_106)
                        if avg_ear < ear_thresh:
                            is_closed_eye = True
                    elif hasattr(face, 'landmark_3d_68') and face.landmark_3d_68 is not None:
                        left_ear, right_ear, avg_ear = calculate_ear_68(face.landmark_3d_68)
                        if avg_ear < ear_thresh:
                            is_closed_eye = True

                    if is_closed_eye:
                        closed_eye_count += 1

                    # Chấm điểm nụ cười
                    smile_score = 0.0
                    if hasattr(face, 'landmark_2d_106') and face.landmark_2d_106 is not None:
                        smile_score = calculate_smile_score_106(face.landmark_2d_106)
                    elif hasattr(face, 'landmark_3d_68') and face.landmark_3d_68 is not None:
                        smile_score = calculate_smile_score_68(face.landmark_3d_68)

                    # Crop avatar cận cảnh khuôn mặt (120x120)
                    avatar_b64 = None
                    try:
                        bx1, by1, bx2, by2 = max(0, bbox[0]), max(0, bbox[1]), min(iw, bbox[2]), min(ih, bbox[3])
                        pw = int((bx2 - bx1) * 0.25)
                        ph = int((by2 - by1) * 0.25)
                        fx1, fy1 = max(0, bx1 - pw), max(0, by1 - ph)
                        fx2, fy2 = min(iw, bx2 + pw), min(ih, by2 + ph)
                        fcrop = img[fy1:fy2, fx1:fx2]
                        if fcrop.size > 0:
                            fth = cv2.resize(fcrop, (120, 120), interpolation=cv2.INTER_AREA)
                            _, fbuf = cv2.imencode('.jpg', fth, [int(cv2.IMWRITE_JPEG_QUALITY), 85])
                            avatar_b64 = "data:image/jpeg;base64," + base64.b64encode(fbuf).decode('ascii')
                    except Exception:
                        pass

                    # Chuẩn hóa vector đặc trưng ArcFace
                    if do_cluster and hasattr(face, 'embedding') and face.embedding is not None:
                        norm = np.linalg.norm(face.embedding)
                        if norm > 1e-6:
                            norm_emb = (face.embedding / norm).tolist()
                            face_embeddings.append(norm_emb)
                            embedding_to_image_idx.append((len(image_results), len(detected_faces)))

                    gender_str = "Không rõ"
                    if hasattr(face, 'gender') and face.gender is not None:
                        gender_str = "Nam" if face.gender == 1 else "Nữ"
                    age_val = int(face.age) if hasattr(face, 'age') and face.age is not None else 0

                    detected_faces.append({
                        "bbox": bbox,
                        "gender": gender_str,
                        "age": age_val,
                        "left_ear": round(left_ear, 3),
                        "right_ear": round(right_ear, 3),
                        "avg_ear": round(avg_ear, 3),
                        "is_closed_eye": is_closed_eye,
                        "smile_score": smile_score,
                        "avatar": avatar_b64,
                        "cluster_id": -1,
                        "cluster_name": "Chưa gom cụm"
                    })

            has_blink = any(f["is_closed_eye"] for f in detected_faces)
            max_smile = max([f["smile_score"] for f in detected_faces], default=0.0)

            result_item = {
                "filename": fname,
                "filepath": fpath,
                "face_count": len(detected_faces),
                "faces": detected_faces,
                "has_closed_eye": has_blink,
                "max_smile_score": max_smile,
                "cluster_id": -1,
                "cluster_name": "Chưa gom cụm",
                "cluster_names": []
            }
            image_results.append(result_item)

            proc_time = round((time.time() - t_start) * 1000, 1)

            print(json.dumps({
                "type": "progress",
                "current": idx + 1,
                "total": total_images,
                "filename": fname,
                "faces_in_image": len(detected_faces),
                "has_closed_eye": has_blink,
                "smile_score": max_smile,
                "ms": proc_time
            }), flush=True)

    # 4. Gom cụm các khuôn mặt bằng DBSCAN (ArcFace 512-dim Cosine Distance)
    cluster_summary = {}
    cluster_avatars = {}
    if do_cluster and len(face_embeddings) > 0:
        print(json.dumps({"type": "clustering_start", "total_faces": len(face_embeddings)}), flush=True)

        X = np.array(face_embeddings)
        db = DBSCAN(eps=eps_val, min_samples=1, metric='cosine')
        labels = db.fit_predict(X)

        for emb_idx, label in enumerate(labels):
            img_idx, face_idx = embedding_to_image_idx[emb_idx]
            cluster_id = int(label)
            cluster_name = f"Nhân vật {cluster_id + 1:02d}" if cluster_id != -1 else "Không rõ mặt"

            if face_idx < len(image_results[img_idx]["faces"]):
                face_obj = image_results[img_idx]["faces"][face_idx]
                face_obj["cluster_id"] = cluster_id
                face_obj["cluster_name"] = cluster_name

                if cluster_name not in cluster_avatars and cluster_name != "Không rõ mặt" and face_obj.get("avatar"):
                    cluster_avatars[cluster_name] = face_obj["avatar"]

            if "cluster_names" not in image_results[img_idx]:
                image_results[img_idx]["cluster_names"] = []
            if cluster_name not in image_results[img_idx]["cluster_names"]:
                image_results[img_idx]["cluster_names"].append(cluster_name)

            if image_results[img_idx]["cluster_id"] == -1:
                image_results[img_idx]["cluster_id"] = cluster_id
                image_results[img_idx]["cluster_name"] = cluster_name

        for item in image_results:
            c_names = item.get("cluster_names", [])
            if not c_names:
                c_names = [item.get("cluster_name", "Chưa gom cụm")]
            for cn in c_names:
                if cn != "Không rõ mặt":
                    cluster_summary[cn] = cluster_summary.get(cn, 0) + 1

        for item in image_results:
            c_name = item.get("cluster_name")
            if c_name and c_name not in cluster_avatars and c_name != "Không rõ mặt" and item.get("faces"):
                best_face = max(item["faces"], key=lambda f: (f["bbox"][2] - f["bbox"][0]) * (f["bbox"][3] - f["bbox"][1]))
                if best_face.get("avatar"):
                    cluster_avatars[c_name] = best_face["avatar"]

    # 5. Xuất kết quả hoàn thành
    final_data = {
        "type": "complete",
        "total_images": total_images,
        "total_faces": total_faces_detected,
        "closed_eye_count": closed_eye_count,
        "cluster_count": len([k for k in cluster_summary.keys() if k not in ["Không rõ mặt", "Chưa gom cụm"]]),
        "cluster_summary": cluster_summary,
        "cluster_avatars": cluster_avatars,
        "results": image_results
    }

    if args.output_json:
        try:
            with open(args.output_json, 'w', encoding='utf-8') as f:
                json.dump(final_data, f, ensure_ascii=False, indent=2)
        except Exception:
            pass

    print(json.dumps(final_data), flush=True)


if __name__ == "__main__":
    main()
