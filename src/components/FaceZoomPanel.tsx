import React, { useEffect, useState, useRef } from 'react';
import {
  Image as ImageIcon,
  AlertTriangle,
  CheckCircle,
  Eye,
  Focus,
  RefreshCw,
  Users,
  Smile,
  Sparkles,
  Check,
  RotateCw,
  RotateCcw
} from 'lucide-react';
import { PhotoItem, PhotoFaceItem } from '../types';
import { detectFacesWithAvatars } from '../utils/aiDetection';
import { previewQueue } from '../utils/previewQueue';

interface FaceZoomPanelProps {
  photo: PhotoItem | null;
  isOpen: boolean;
  onClose: () => void;
  width?: number;
  selectedCluster?: string;
  onSelectCluster?: (clusterName: string) => void;
  onOpenInsightModal?: () => void;
  faceClusters?: { name: string; count: number; avatar?: string }[];
}

export const FaceZoomPanel = React.memo<FaceZoomPanelProps>(({
  photo,
  isOpen,
  onClose,
  width = 340,
  selectedCluster,
  onSelectCluster,
  onOpenInsightModal,
  faceClusters,
}) => {
  const [highResUrl, setHighResUrl] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(false);
  const [detectedFaces, setDetectedFaces] = useState<PhotoFaceItem[]>([]);
  const [detectingFaces, setDetectingFaces] = useState<boolean>(false);
  const [orientation, setOrientation] = useState<number>(photo?.orientation || 1);
  const [manualRotation, setManualRotation] = useState<number>(0);

  const getRotationDeg = (ori: number) => {
    switch (ori) {
      case 6: return 90;
      case 3: return 180;
      case 8: return 270;
      default: return 0;
    }
  };

  const totalRotation = (getRotationDeg(orientation) + manualRotation) % 360;

  // Đồng bộ ảnh và khuôn mặt khi đổi photo
  useEffect(() => {
    if (!photo || !isOpen) {
      setHighResUrl('');
      setDetectedFaces([]);
      return;
    }

    let isMounted = true;
    setManualRotation(0);

    // Xác định EXIF Orientation từ cache hoặc nạp nhanh qua previewQueue
    const cachedOri = (photo.filePath ? previewQueue.getCachedOrientation(photo.filePath) : null) || photo.orientation || 1;
    setOrientation(cachedOri);
    if (photo.filePath && cachedOri === 1) {
      previewQueue.load(photo.filePath).then((res) => {
        if (isMounted && res?.orientation && res.orientation > 1) {
          setOrientation(res.orientation);
        }
      });
    }

    // 1. Nếu ảnh đã có kết quả quét khuôn mặt từ InsightFace thì nạp ngay
    if (photo.faces && photo.faces.length > 0) {
      setDetectedFaces(photo.faces);
    } else {
      setDetectedFaces([]);
    }

    // 2. Hiển thị ảnh tức thì từ previewUrl
    if (photo.previewUrl) {
      setHighResUrl(photo.previewUrl);
      setLoading(false);
    } else {
      setLoading(true);
    }

    // 3. Nạp ảnh độ nét cao trong nền
    const loadHighRes = async () => {
      if ((window as any).electronAPI?.getBase64Data) {
        try {
          const fullRes = await (window as any).electronAPI.getBase64Data(photo.filePath);
          if (isMounted && fullRes) {
            setHighResUrl(fullRes);
            setLoading(false);
            return;
          }
        } catch {}
      }

      if (isMounted && !photo.previewUrl) {
        setHighResUrl(`app-thumb:///${encodeURIComponent(photo.filePath)}`);
        setLoading(false);
      }
    };

    loadHighRes();

    return () => {
      isMounted = false;
    };
  }, [photo?.id, photo?.filePath, photo?.previewUrl, photo?.faces, isOpen]);

  // Nhận diện khuôn mặt & Tự động crop avatar cận cảnh cho từng khuôn mặt
  const handleImageLoaded = async (e: React.SyntheticEvent<HTMLImageElement>) => {
    const img = e.currentTarget;
    const nw = img.naturalWidth || img.width;
    const nh = img.naturalHeight || img.height;

    // A. Nếu ảnh đã có danh sách photo.faces (từ InsightFace)
    if (photo?.faces && photo.faces.length > 0) {
      const needsAvatar = photo.faces.some((f) => !f.avatar);
      if (needsAvatar && nw > 0 && nh > 0) {
        setDetectingFaces(true);
        try {
          // Thử phát hiện qua MediaPipe để có avatar siêu chuẩn trực tiếp từ ảnh
          const mpFaces = await detectFacesWithAvatars(img);

          // Canvas fallback nếu cần
          const canvas = document.createElement('canvas');
          canvas.width = 120;
          canvas.height = 120;
          const ctx = canvas.getContext('2d');

          const updated = photo.faces.map((f, i) => {
            if (f.avatar) return f;

            // 1. Ưu tiên lấy avatar từ MediaPipe phát hiện trực tiếp trên ảnh
            if (mpFaces && mpFaces[i] && mpFaces[i].avatar) {
              return { ...f, avatar: mpFaces[i].avatar };
            }

            // 2. Thử crop từ bbox của InsightFace
            if (f.bbox && f.bbox.length === 4 && ctx) {
              ctx.clearRect(0, 0, 120, 120);
              const [bx1, by1, bx2, by2] = f.bbox;
              let x1 = bx1, y1 = by1, x2 = bx2, y2 = by2;
              const maxBbox = Math.max(bx2, by2);
              if (maxBbox <= 1080 && Math.max(nw, nh) > 1200) {
                const scale = Math.max(nw, nh) / 1080.0;
                x1 *= scale;
                y1 *= scale;
                x2 *= scale;
                y2 *= scale;
              }
              const pw = (x2 - x1) * 0.25;
              const ph = (y2 - y1) * 0.25;
              const sx = Math.max(0, x1 - pw);
              const sy = Math.max(0, y1 - ph);
              const sw = Math.min(nw - sx, (x2 - x1) + pw * 2);
              const sh = Math.min(nh - sy, (y2 - y1) + ph * 2);
              if (sw > 0 && sh > 0) {
                ctx.drawImage(img, sx, sy, sw, sh, 0, 0, 120, 120);
                const av = canvas.toDataURL('image/jpeg', 0.85);
                return { ...f, avatar: av };
              }
            }

            return f;
          });

          setDetectedFaces(updated);
        } catch (err) {
          console.warn('Face crop error:', err);
        } finally {
          setDetectingFaces(false);
        }
        return;
      } else {
        setDetectedFaces(photo.faces);
        return;
      }
    }

    // B. Nếu chưa có photo.faces, nhận diện thời gian thực bằng MediaPipe
    setDetectingFaces(true);
    try {
      const faces = await detectFacesWithAvatars(img);
      if (faces && faces.length > 0) {
        const mapped: PhotoFaceItem[] = faces.map((f, i) => ({
          id: `face-${i}`,
          bbox: f.bbox,
          avatar: f.avatar,
          is_closed_eye: f.isBlink,
          eyeScore: f.eyeScore,
          smile_score: f.smileScore,
          cluster_name: photo?.clusterName && photo.clusterName !== 'Chưa gom cụm' ? photo.clusterName : undefined,
        }));
        setDetectedFaces(mapped);
      }
    } catch (err) {
      console.warn('Real-time face detection error:', err);
    } finally {
      setDetectingFaces(false);
    }
  };

  if (!isOpen || !photo) return null;

  const eyeScore = photo.aiData?.eyeOpennessScore || (photo.aiData?.isBlink ? 35 : 92);
  const sharpnessScore = photo.aiData?.sharpnessScore || photo.aiData?.overallPhotoQualityScore || 85;
  const isBlink = photo.aiData?.isBlink || false;

  const currentFaces = detectedFaces.length > 0 ? detectedFaces : (photo.faces && photo.faces.length > 0 ? photo.faces : []);

  return (
    <div
      style={{ width: `${Math.max(width, 330)}px` }}
      className="bg-zinc-950 border-l border-zinc-800/90 flex flex-col z-30 select-none shadow-2xl shrink-0"
    >
      {/* Panel Header */}
      <div className="h-11 px-3 border-b border-zinc-800 flex items-center justify-between bg-zinc-900/80">
        <div className="flex items-center gap-1.5 font-bold text-xs text-amber-400">
          <ImageIcon className="w-4 h-4 text-amber-400" />
          <span>ẢNH ĐANG CHỌN (ĐỘ PHÂN GIẢI CAO)</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            onClick={() => setManualRotation((prev) => (prev - 90 + 360) % 360)}
            className="p-1 rounded text-zinc-400 hover:text-white hover:bg-zinc-800 transition-colors"
            title="Xoay ngược chiều kim đồng hồ (90°)"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => setManualRotation((prev) => (prev + 90) % 360)}
            className="p-1 rounded text-zinc-400 hover:text-white hover:bg-zinc-800 transition-colors"
            title="Xoay theo chiều kim đồng hồ (90°)"
          >
            <RotateCw className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={onClose}
            className="text-zinc-400 hover:text-white text-xs font-mono px-2 py-0.5 rounded hover:bg-zinc-800 transition-colors ml-1"
            title="Đóng bảng xem thử"
          >
            ✕
          </button>
        </div>
      </div>

      {/* Content Area */}
      <div className="flex-1 overflow-y-auto p-3 space-y-3 sidebar-scroll">
        {/* Tên tệp & Trạng thái tải */}
        <div className="text-[11px] text-zinc-400 font-mono flex items-center justify-between bg-zinc-900/60 p-2 rounded border border-zinc-800">
          <span className="truncate font-semibold text-zinc-300">Tệp: {photo.fileName}</span>
          {(loading || detectingFaces) && <RefreshCw className="w-3.5 h-3.5 text-amber-400 animate-spin shrink-0" />}
        </div>

        {/* Khung hiển thị ảnh lớn */}
        <div className="bg-zinc-900 border border-zinc-800 rounded-xl overflow-hidden shadow-xl p-3 space-y-2.5">
          <div className="w-full aspect-[3/4] bg-black rounded-lg overflow-hidden border border-zinc-800 relative shadow-inner flex items-center justify-center group">
            {highResUrl ? (
              <img
                src={highResUrl}
                alt={photo.fileName}
                crossOrigin="anonymous"
                onLoad={handleImageLoaded}
                style={{
                  imageOrientation: 'none',
                  transform: totalRotation ? `rotate(${totalRotation}deg) scale(${totalRotation % 180 !== 0 ? 0.75 : 1})` : 'none',
                }}
                className="w-full h-full object-contain transition-transform duration-200"
              />
            ) : (
              <div className="flex flex-col items-center justify-center gap-2 text-zinc-500">
                <RefreshCw className="w-5 h-5 animate-spin" />
                <span className="text-[10px]">Đang nạp ảnh nét...</span>
              </div>
            )}

            {/* Best Shot Badge Overlay */}
            {photo.isBestShot && (
              <div className="absolute top-2 left-2 flex items-center gap-1 z-10 pointer-events-none">
                <span className="bg-gradient-to-r from-amber-400 via-yellow-400 to-amber-500 text-black text-[10px] font-black px-2 py-0.5 rounded-md shadow-lg border border-yellow-200 flex items-center gap-1">
                  <span>⭐</span> BEST SHOT
                </span>
              </div>
            )}

            {/* Status Badge Overlay (Mở / Nhắm mắt) */}
            {photo.aiData && (
              <div className="absolute top-2 right-2 flex items-center gap-1 z-10 pointer-events-none">
                {isBlink ? (
                  <span className="bg-rose-600/90 text-rose-100 text-[10px] font-bold px-2 py-0.5 rounded-md shadow-lg flex items-center gap-1 border border-rose-400/40">
                    <AlertTriangle className="w-3 h-3" /> NHẮM MẮT
                  </span>
                ) : (
                  <span className="bg-emerald-600/90 text-emerald-100 text-[10px] font-bold px-2 py-0.5 rounded-md shadow-lg flex items-center gap-1 border border-emerald-400/40">
                    <CheckCircle className="w-3 h-3" /> MỞ MẮT
                  </span>
                )}
              </div>
            )}

            {/* 🌟 THANH KHUÔN MẶT NỔI NGAY TRÊN ẢNH (BẤM VÀO ĐỂ LỌC RIÊNG NGƯỜI ĐÓ) */}
            {currentFaces.length > 0 && (
              <div className="absolute bottom-2 left-2 right-2 z-20 flex flex-col gap-1.5 pointer-events-auto">
                <div className="bg-black/90 backdrop-blur-md border border-zinc-700/90 rounded-xl p-2 shadow-2xl flex items-center gap-2 overflow-x-auto no-scrollbar">
                  <span className="text-[10px] font-bold text-amber-400 uppercase tracking-wider shrink-0 flex items-center gap-1 pl-1">
                    <Users className="w-3.5 h-3.5 text-amber-400" />
                    <span>Mặt ({currentFaces.length}):</span>
                  </span>

                  {currentFaces.map((face, idx) => {
                    const faceName = face.cluster_name || (face.cluster_id !== undefined && face.cluster_id !== -1 ? `Nhân vật ${face.cluster_id + 1 < 10 ? '0' : ''}${face.cluster_id + 1}` : `Khuôn mặt ${idx + 1}`);
                    const isCurrentlyFiltering = selectedCluster && selectedCluster !== 'all' && (face.cluster_name === selectedCluster || faceName === selectedCluster);
                    const isClosed = face.is_closed_eye || false;
                    const eyeVal = face.eyeScore || (face.avg_ear ? Math.min(100, Math.round(face.avg_ear * 250)) : (isClosed ? 25 : 94));

                    return (
                      <button
                        key={idx}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (face.cluster_name && face.cluster_name !== 'Chưa gom cụm' && face.cluster_name !== 'Không rõ mặt') {
                            onSelectCluster?.(face.cluster_name);
                          } else if (onOpenInsightModal) {
                            onOpenInsightModal();
                          }
                        }}
                        className={`flex items-center gap-2 px-2.5 py-1.5 rounded-lg border transition-all cursor-pointer shrink-0 shadow-lg ${
                          isCurrentlyFiltering
                            ? 'bg-purple-600 border-purple-300 text-white ring-2 ring-purple-400 font-bold'
                            : 'bg-zinc-900/95 hover:bg-zinc-800 border-zinc-700 text-zinc-200 hover:border-amber-400 hover:scale-105'
                        }`}
                        title={isCurrentlyFiltering ? `Bấm để hủy lọc [${faceName}]` : `Bấm để lọc riêng album của [${faceName}]`}
                      >
                        {/* Circular Avatar */}
                        <div className="w-8 h-8 rounded-full overflow-hidden border-2 border-amber-400 shrink-0 bg-black relative shadow">
                          {face.avatar || faceClusters?.find((c) => c.name === faceName || c.name === face.cluster_name)?.avatar ? (
                            <img
                              src={face.avatar || faceClusters?.find((c) => c.name === faceName || c.name === face.cluster_name)?.avatar}
                              alt={faceName}
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <Users className="w-4 h-4 m-auto text-amber-400" />
                          )}
                          {isClosed && (
                            <div className="absolute inset-0 bg-rose-600/80 flex items-center justify-center">
                              <AlertTriangle className="w-3 h-3 text-white" />
                            </div>
                          )}
                        </div>

                        {/* Name & Eye status */}
                        <div className="flex flex-col text-left">
                          <span className="text-[11px] font-bold leading-tight flex items-center gap-1">
                            {faceName}
                            {isCurrentlyFiltering && (
                              <span className="text-[8.5px] bg-white text-purple-700 px-1 rounded font-bold">
                                ĐANG LỌC
                              </span>
                            )}
                          </span>
                          <span className={`text-[9.5px] font-mono leading-tight ${isClosed ? 'text-rose-400 font-bold' : 'text-emerald-400'}`}>
                            {isClosed ? 'Nhắm mắt' : `Mắt: ${eyeVal}%`}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Điểm chất lượng chung của ảnh */}
          <div className="grid grid-cols-2 gap-2 text-[10px] font-mono font-semibold">
            <div className="bg-zinc-950 p-2 rounded-lg border border-zinc-800 flex items-center justify-between">
              <span className="text-zinc-400 flex items-center gap-1">
                <Eye className="w-3.5 h-3.5 text-cyan-400" /> Mắt:
              </span>
              <span className={isBlink ? 'text-rose-400 font-bold' : 'text-emerald-400 font-bold'}>
                {eyeScore}%
              </span>
            </div>

            <div className="bg-zinc-950 p-2 rounded-lg border border-zinc-800 flex items-center justify-between">
              <span className="text-zinc-400 flex items-center gap-1">
                <Focus className="w-3.5 h-3.5 text-amber-400" /> Nét:
              </span>
              <span className="text-amber-400 font-bold">
                {sharpnessScore}%
              </span>
            </div>
          </div>
        </div>

        {/* 👤 BẢNG CHI TIẾT CÁC KHUÔN MẶT TRONG ẢNH */}
        <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-3 space-y-2.5 shadow-xl">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 font-bold text-xs text-amber-400">
              <Users className="w-4 h-4 text-amber-400" />
              <span>CHI TIẾT TỪNG NGƯỜI ({currentFaces.length})</span>
            </div>
            {selectedCluster && selectedCluster !== 'all' && (
              <button
                onClick={() => onSelectCluster?.('all')}
                className="text-[10px] text-zinc-400 hover:text-white bg-zinc-800 hover:bg-zinc-700 px-2 py-0.5 rounded transition-all cursor-pointer font-medium"
              >
                Hủy lọc
              </button>
            )}
          </div>

          {/* Danh sách các khuôn mặt */}
          {currentFaces.length > 0 ? (
            <div className="space-y-2">
              {currentFaces.map((face, idx) => {
                const faceName = face.cluster_name || (face.cluster_id !== undefined && face.cluster_id !== -1 ? `Nhân vật ${face.cluster_id + 1 < 10 ? '0' : ''}${face.cluster_id + 1}` : `Khuôn mặt ${idx + 1}`);
                const isCurrentlyFiltering = selectedCluster && selectedCluster !== 'all' && (face.cluster_name === selectedCluster || faceName === selectedCluster);
                const isClosed = face.is_closed_eye || false;
                const eyeVal = face.eyeScore || (face.avg_ear ? Math.min(100, Math.round(face.avg_ear * 250)) : (isClosed ? 25 : 94));
                const smileVal = face.smile_score !== undefined ? Math.round(face.smile_score) : 0;

                return (
                  <div
                    key={idx}
                    onClick={() => {
                      if (face.cluster_name && face.cluster_name !== 'Chưa gom cụm' && face.cluster_name !== 'Không rõ mặt') {
                        onSelectCluster?.(face.cluster_name);
                      } else if (onOpenInsightModal) {
                        onOpenInsightModal();
                      }
                    }}
                    className={`p-2.5 rounded-xl border transition-all cursor-pointer flex items-center gap-3 relative group ${
                      isCurrentlyFiltering
                        ? 'bg-purple-950/80 border-purple-500 ring-2 ring-purple-500/50 shadow-lg shadow-purple-900/40'
                        : 'bg-zinc-950/90 border-zinc-800 hover:border-amber-400/80 hover:bg-zinc-800/90'
                    }`}
                  >
                    {/* Ảnh đại diện cận cảnh khuôn mặt */}
                    <div className="relative w-13 h-13 rounded-full overflow-hidden border-2 border-amber-400/80 bg-zinc-900 shrink-0 shadow-md">
                      {face.avatar || faceClusters?.find((c) => c.name === faceName || c.name === face.cluster_name)?.avatar ? (
                        <img
                          src={face.avatar || faceClusters?.find((c) => c.name === faceName || c.name === face.cluster_name)?.avatar}
                          alt={faceName}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-zinc-600 bg-zinc-900">
                          <Users className="w-6 h-6 text-zinc-500" />
                        </div>
                      )}

                      {/* Biểu tượng cảnh báo nếu nhắm mắt */}
                      {isClosed && (
                        <div className="absolute inset-0 bg-rose-950/70 flex items-center justify-center" title="Nhắm mắt / Chớp mắt">
                          <AlertTriangle className="w-4 h-4 text-rose-400" />
                        </div>
                      )}
                    </div>

                    {/* Thông tin & Chỉ số khuôn mặt */}
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between mb-1">
                        <span className="font-bold text-xs text-zinc-100 truncate flex items-center gap-1.5">
                          {faceName}
                          {isCurrentlyFiltering && (
                            <span className="bg-purple-600 text-white text-[9px] font-bold px-1.5 py-0.2 rounded-full font-mono flex items-center gap-0.5">
                              <Check className="w-2.5 h-2.5" /> ĐANG LỌC
                            </span>
                          )}
                        </span>
                        {face.gender && (
                          <span className="text-[10px] text-zinc-400 font-mono">
                            {face.gender} {face.age ? `~${face.age}t` : ''}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-2 text-[10.5px] font-mono">
                        <span className={`flex items-center gap-1 font-semibold ${isClosed ? 'text-rose-400' : 'text-emerald-400'}`}>
                          <Eye className="w-3.5 h-3.5" />
                          {isClosed ? 'Nhắm mắt' : `Mở ${eyeVal}%`}
                        </span>
                        {smileVal > 0 && (
                          <span className="text-amber-300 flex items-center gap-0.5">
                            <Smile className="w-3.5 h-3.5" />
                            {smileVal}%
                          </span>
                        )}
                      </div>

                      {/* Nút hành động Lọc nhanh */}
                      <div className="mt-1.5">
                        <span className={`text-[9.5px] font-semibold px-2 py-0.5 rounded transition-all inline-flex items-center gap-1 ${
                          isCurrentlyFiltering
                            ? 'bg-purple-600 text-white'
                            : 'bg-zinc-800 text-amber-400 group-hover:bg-amber-400 group-hover:text-black'
                        }`}>
                          {isCurrentlyFiltering ? '✕ Hủy lọc người này' : '🔍 Bấm để lọc riêng ảnh người này'}
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="p-3 bg-zinc-950/80 rounded-xl border border-zinc-800 text-center space-y-1.5">
              <Users className="w-5 h-5 text-zinc-500 mx-auto" />
              <div className="text-xs text-zinc-400 font-medium">
                {detectingFaces ? 'Đang nhận diện khuôn mặt...' : 'Chưa phát hiện khuôn mặt trong ảnh này'}
              </div>
            </div>
          )}

          {/* Nút Chạy InsightFace Studio nếu chưa quét gom cụm */}
          {(!photo.faces || photo.faces.length === 0 || photo.faces.every(f => !f.cluster_name || f.cluster_name === 'Chưa gom cụm')) && onOpenInsightModal && (
            <button
              onClick={onOpenInsightModal}
              title="Gom cụm và hiển thị danh sách khuôn mặt nhân vật lên thanh công cụ bên trên để lọc trên App. Giữ nguyên 100% file gốc trên ổ cứng."
              className="w-full mt-2 py-2 px-3 rounded-lg bg-gradient-to-r from-purple-700 via-indigo-700 to-purple-800 hover:from-purple-600 hover:to-indigo-600 text-white text-xs font-bold flex items-center justify-center gap-1.5 shadow-lg transition-all cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5 text-amber-300" />
              <span>Gom Cụm Mặt Nhân Vật (Chỉ Lọc Trên App)</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
});