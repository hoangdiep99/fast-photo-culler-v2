import React, { useState, useEffect } from 'react';
import { X, Sparkles, Users, Eye, Smile, Play, Square, FolderCheck, CheckCircle2, AlertCircle, Cpu, Sliders, ChevronRight } from 'lucide-react';

interface InsightStudioModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentFolder: string | null;
  onRefreshFolder?: () => void;
  onAddToast?: (toast: { id?: string; title: string; message: string; type: 'success' | 'warning' | 'info' | 'error' }) => void;
  onClustersFound?: (results: any[], clusterSummary: Record<string, number>, clusterAvatars?: Record<string, string>) => void;
  onSelectCluster?: (clusterName: string) => void;
}

export const InsightStudioModal: React.FC<InsightStudioModalProps> = ({
  isOpen,
  onClose,
  currentFolder,
  onRefreshFolder,
  onAddToast,
  onClustersFound,
  onSelectCluster,
}) => {
  // Options
  const [aiProfile, setAiProfile] = useState<'turbo' | 'balanced' | 'accurate'>(() => {
    try {
      const saved = localStorage.getItem('fast_photo_culler_insight_profile');
      if (saved === 'turbo' || saved === 'balanced' || saved === 'accurate') return saved;
    } catch {}
    return 'turbo';
  });
  const [enableCluster, setEnableCluster] = useState<boolean>(true);
  const [epsThreshold, setEpsThreshold] = useState<number>(0.42);
  const [enableEar, setEnableEar] = useState<boolean>(true);
  const [earThreshold, setEarThreshold] = useState<number>(0.22);
  const [enableSmile, setEnableSmile] = useState<boolean>(true);

  const selectedModelPack: 'buffalo_s' | 'buffalo_l' = aiProfile === 'accurate' ? 'buffalo_l' : 'buffalo_s';
  const selectedDetSize: number = aiProfile === 'turbo' ? 480 : 640;

  // Status
  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<string>('Sẵn sàng xử lý với mô hình InsightFace Turbo (buffalo_s)');
  const [progress, setProgress] = useState<{
    current: number;
    total: number;
    filename: string;
    facesInImage: number;
    hasClosedEye: boolean;
    smileScore: number;
    ms: number;
  }>({
    current: 0,
    total: 0,
    filename: '',
    facesInImage: 0,
    hasClosedEye: false,
    smileScore: 0,
    ms: 0,
  });

  const [completedSummary, setCompletedSummary] = useState<{
    totalImages: number;
    totalFaces: number;
    closedEyeCount: number;
    clusterCount: number;
    clusterSummary: Record<string, number>;
    clusterAvatars?: Record<string, string>;
  } | null>(null);

  useEffect(() => {
    if (!window.electronAPI) return;

    const unsubProgress = window.electronAPI.onInsightProgress?.((data) => {
      setProgress({
        current: data.current,
        total: data.total,
        filename: data.filename,
        facesInImage: data.faces_in_image,
        hasClosedEye: data.has_closed_eye,
        smileScore: data.smile_score,
        ms: data.ms,
      });
      setStatusMessage(`Đang quét: ${data.filename} (${data.current}/${data.total})`);
    });

    const unsubComplete = window.electronAPI.onInsightComplete?.((data) => {
      setIsRunning(false);
      setCompletedSummary({
        totalImages: data.total_images,
        totalFaces: data.total_faces,
        closedEyeCount: data.closed_eye_count,
        clusterCount: data.cluster_count,
        clusterSummary: data.cluster_summary || {},
        clusterAvatars: data.cluster_avatars || {},
      });
      setStatusMessage('✓ Quá trình phân tích hoàn tất xuất sắc!');
      if (data.results && data.results.length > 0) {
        onClustersFound?.(data.results, data.cluster_summary || {}, data.cluster_avatars || {});
      }
      onAddToast?.({
        title: 'InsightFace Studio Hoàn Tất',
        message: `Đã gom thành ${data.cluster_count} cụm nhân vật! Bạn có thể chọn trực tiếp từng người trên app.`,
        type: 'success',
      });
    });

    const unsubError = window.electronAPI.onInsightError?.((err) => {
      setIsRunning(false);
      setStatusMessage(`❌ Lỗi: ${err.message || 'Không thể xử lý'}`);
      onAddToast?.({
        title: 'Lỗi InsightFace',
        message: err.message || 'Xảy ra lỗi trong quá trình quét',
        type: 'error',
      });
    });

    return () => {
      unsubProgress?.();
      unsubComplete?.();
      unsubError?.();
    };
  }, [onRefreshFolder, onAddToast]);

  if (!isOpen) return null;

  const handleStart = async () => {
    if (!currentFolder) {
      alert('Vui lòng mở một thư mục ảnh trước khi chạy InsightFace Studio!');
      return;
    }
    if (!window.electronAPI?.runInsightStudio) {
      alert('Chức năng chỉ hoạt động trên môi trường ứng dụng máy tính!');
      return;
    }

    setIsRunning(true);
    setCompletedSummary(null);
    setProgress({ current: 0, total: 0, filename: '', facesInImage: 0, hasClosedEye: false, smileScore: 0, ms: 0 });
    setStatusMessage(`Đang khởi tạo mô hình ${selectedModelPack} (${selectedDetSize}px) trên GPU DirectML...`);

    try {
      try {
        localStorage.setItem('fast_photo_culler_insight_profile', aiProfile);
      } catch {}
      await window.electronAPI.runInsightStudio({
        folder: currentFolder,
        cluster: enableCluster,
        copyFiles: false,
        earThreshold: enableEar ? earThreshold : 0.0,
        eps: epsThreshold,
        modelPack: selectedModelPack,
        detSize: selectedDetSize,
      });
    } catch (err: any) {
      setIsRunning(false);
      setStatusMessage(`Lỗi khởi chạy: ${err.message || err}`);
    }
  };

  const handleStop = async () => {
    if (window.electronAPI?.stopInsightStudio) {
      await window.electronAPI.stopInsightStudio();
      setIsRunning(false);
      setStatusMessage('Đã dừng tiến trình.');
    }
  };

  const handleOpenClusterFolder = () => {
    if (!currentFolder || !window.electronAPI?.openInExplorer) return;
    const clusterPath = `${currentFolder}\\_Face_Clusters_AI`;
    window.electronAPI.openInExplorer(clusterPath);
  };

  const pct = progress.total > 0 ? Math.round((progress.current / progress.total) * 100) : 0;

  return (
    <div className="fixed inset-0 bg-black/85 backdrop-blur-md z-50 flex items-center justify-center p-4 animate-in fade-in duration-150 select-none">
      <div className="bg-zinc-900 border border-zinc-800 w-full max-w-2xl rounded-2xl p-6 shadow-2xl flex flex-col gap-5 max-h-[92vh] overflow-y-auto">
        
        {/* Header */}
        <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-tr from-purple-600 to-indigo-500 flex items-center justify-center text-white shadow-lg shadow-purple-500/30">
              <Sparkles size={20} />
            </div>
            <div>
              <h2 className="text-base font-black text-zinc-100 flex items-center gap-2">
                <span>InsightFace Studio AI</span>
                <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-purple-500/20 text-purple-300 border border-purple-500/30">
                  GPU CUDA / DirectML
                </span>
              </h2>
              <p className="text-xs text-zinc-400">Động cơ AI đa luồng + DirectML GPU: {selectedModelPack === 'buffalo_s' ? 'buffalo_s Turbo (Nhanh gấp 3x-5x)' : 'buffalo_l Chính Xác Cao'}</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 hover:bg-zinc-800 rounded-lg text-zinc-400 hover:text-zinc-200 transition-colors"
            title={isRunning ? "Thu nhỏ & Chạy ẩn" : "Đóng cửa sổ"}
          >
            <X size={18} />
          </button>
        </div>

        {/* Current Folder Path */}
        <div className="bg-zinc-950 p-3 rounded-xl border border-zinc-800/80 flex items-center justify-between text-xs">
          <span className="text-zinc-400 font-medium">Thư mục nguồn:</span>
          <span className="font-mono text-zinc-200 truncate max-w-md" title={currentFolder || ''}>
            {currentFolder || 'Chưa chọn thư mục nào'}
          </span>
        </div>

        {/* Model AI Speed Selector */}
        <div className="bg-zinc-950/70 border border-zinc-800/90 rounded-xl p-3 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-zinc-200 flex items-center gap-1.5">
              <Cpu size={14} className="text-purple-400" />
              <span>Chế độ Model AI nhận diện</span>
            </span>
            <span className="text-[10.5px] font-mono text-emerald-400">
              {aiProfile === 'turbo' ? '~20-30ms/ảnh (Khuyên dùng)' : aiProfile === 'balanced' ? '~35-50ms/ảnh' : '~80-120ms/ảnh'}
            </span>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <button
              type="button"
              disabled={isRunning}
              onClick={() => setAiProfile('turbo')}
              className={`p-2 rounded-lg border text-left transition-all cursor-pointer ${
                aiProfile === 'turbo'
                  ? 'bg-purple-600/25 border-purple-400 text-white shadow-sm'
                  : 'bg-zinc-900/70 border-zinc-800 text-zinc-400 hover:border-zinc-700'
              }`}
            >
              <div className="text-[11.5px] font-bold">⚡ Siêu Tốc</div>
              <div className="text-[10px] opacity-80">buffalo_s • 480px (Nhanh 3x-5x)</div>
            </button>
            <button
              type="button"
              disabled={isRunning}
              onClick={() => setAiProfile('balanced')}
              className={`p-2 rounded-lg border text-left transition-all cursor-pointer ${
                aiProfile === 'balanced'
                  ? 'bg-purple-600/25 border-purple-400 text-white shadow-sm'
                  : 'bg-zinc-900/70 border-zinc-800 text-zinc-400 hover:border-zinc-700'
              }`}
            >
              <div className="text-[11.5px] font-bold">⚖️ Cân Bằng</div>
              <div className="text-[10px] opacity-80">buffalo_s • 640px (Ảnh nhóm xa)</div>
            </button>
            <button
              type="button"
              disabled={isRunning}
              onClick={() => setAiProfile('accurate')}
              className={`p-2 rounded-lg border text-left transition-all cursor-pointer ${
                aiProfile === 'accurate'
                  ? 'bg-purple-600/25 border-purple-400 text-white shadow-sm'
                  : 'bg-zinc-900/70 border-zinc-800 text-zinc-400 hover:border-zinc-700'
              }`}
            >
              <div className="text-[11.5px] font-bold">🎯 Chuyên Sâu</div>
              <div className="text-[10px] opacity-80">buffalo_l • 640px (Model nặng)</div>
            </button>
          </div>
        </div>

        {/* 3 Core Features Switches */}
        <div className="space-y-3">
          
          {/* FEATURE 1: ArcFace + DBSCAN */}
          <div className="bg-zinc-950/70 border border-zinc-800/90 rounded-xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="p-2 bg-blue-500/10 text-blue-400 rounded-lg border border-blue-500/20">
                  <Users size={16} />
                </div>
                <div>
                  <h4 className="text-xs font-bold text-zinc-200">1. Gom cụm khuôn mặt từng người (ArcFace + DBSCAN)</h4>
                  <p className="text-[11px] text-zinc-400">Trích xuất vector 512 chiều & tự động gom ảnh cùng một người</p>
                </div>
              </div>
              <input
                type="checkbox"
                checked={enableCluster}
                onChange={(e) => setEnableCluster(e.target.checked)}
                disabled={isRunning}
                className="w-4 h-4 accent-purple-600 rounded cursor-pointer"
              />
            </div>

            {enableCluster && (
              <div className="pl-9 space-y-2.5 pt-1 text-xs border-t border-zinc-800/60">
                <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-emerald-950/40 border border-emerald-500/30 text-emerald-300 text-[11.5px]">
                  <span>🔒</span>
                  <span><b>An toàn 100%:</b> Chỉ hiển thị và lọc nhân vật trên App — <b>không copy / gom file ở ổ cứng</b>.</span>
                </div>

                <div className="flex items-center justify-between text-[11px] text-zinc-400">
                  <span>Độ nhạy khoảng cách Cosine (eps): <b className="text-zinc-200 font-mono">{epsThreshold}</b></span>
                  <input
                    type="range"
                    min="0.30"
                    max="0.55"
                    step="0.01"
                    value={epsThreshold}
                    onChange={(e) => setEpsThreshold(parseFloat(e.target.value))}
                    disabled={isRunning}
                    className="w-32 accent-purple-500 cursor-pointer"
                  />
                </div>
              </div>
            )}
          </div>

          {/* FEATURE 2: EAR Blink Detection */}
          <div className="bg-zinc-950/70 border border-zinc-800/90 rounded-xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="p-2 bg-emerald-500/10 text-emerald-400 rounded-lg border border-emerald-500/20">
                  <Eye size={16} />
                </div>
                <div>
                  <h4 className="text-xs font-bold text-zinc-200">2. Tự động bắt mắt nhắm / chớp mắt (Tỷ lệ EAR)</h4>
                  <p className="text-[11px] text-zinc-400">Tính toán tỷ lệ hình học Eye Aspect Ratio từ 106 điểm landmark</p>
                </div>
              </div>
              <input
                type="checkbox"
                checked={enableEar}
                onChange={(e) => setEnableEar(e.target.checked)}
                disabled={isRunning}
                className="w-4 h-4 accent-purple-600 rounded cursor-pointer"
              />
            </div>

            {enableEar && (
              <div className="pl-9 space-y-1.5 pt-1 text-xs border-t border-zinc-800/60">
                <div className="flex items-center justify-between text-[11px] text-zinc-400">
                  <span>Ngưỡng phát hiện mắt nhắm (EAR): <b className="text-zinc-200 font-mono">{earThreshold}</b></span>
                  <input
                    type="range"
                    min="0.15"
                    max="0.30"
                    step="0.01"
                    value={earThreshold}
                    onChange={(e) => setEarThreshold(parseFloat(e.target.value))}
                    disabled={isRunning}
                    className="w-32 accent-emerald-500 cursor-pointer"
                  />
                </div>
                <span className="text-[10px] text-zinc-500 italic block">Mắt mở to bình thường ~0.35, mắt chớp/nhắm &lt; 0.22.</span>
              </div>
            )}
          </div>

          {/* FEATURE 3: Smile Meter */}
          <div className="bg-zinc-950/70 border border-zinc-800/90 rounded-xl p-4 flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="p-2 bg-amber-500/10 text-amber-400 rounded-lg border border-amber-500/20">
                <Smile size={16} />
              </div>
              <div>
                <h4 className="text-xs font-bold text-zinc-200">3. Đo lường nụ cười & Chấm điểm ưu tiên ảnh đẹp</h4>
                <p className="text-[11px] text-zinc-400">Đo độ nâng khóe môi & độ hở miệng để tìm ảnh tươi cười rạng rỡ nhất</p>
              </div>
            </div>
            <input
              type="checkbox"
              checked={enableSmile}
              onChange={(e) => setEnableSmile(e.target.checked)}
              disabled={isRunning}
              className="w-4 h-4 accent-purple-600 rounded cursor-pointer"
            />
          </div>

        </div>

        {/* Progress Display */}
        {(isRunning || progress.total > 0) && (
          <div className="bg-zinc-950 border border-zinc-800 p-4 rounded-xl space-y-2.5">
            <div className="flex items-center justify-between text-xs font-mono">
              <span className="text-zinc-300 font-bold flex items-center gap-1.5">
                <Cpu size={14} className={isRunning ? 'animate-spin text-purple-400' : 'text-zinc-400'} />
                <span>{statusMessage}</span>
              </span>
              <span className="text-purple-400 font-black">{pct}%</span>
            </div>

            {/* Progress Bar */}
            <div className="w-full h-2 bg-zinc-800 rounded-full overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-blue-500 via-purple-500 to-indigo-500 transition-all duration-150"
                style={{ width: `${pct}%` }}
              />
            </div>

            {/* Stats row */}
            <div className="grid grid-cols-3 gap-2 pt-1 text-[11px] font-mono text-zinc-400">
              <div className="bg-zinc-900/60 p-1.5 rounded border border-zinc-800/60 text-center">
                <span>Số mặt/ảnh: </span>
                <b className="text-zinc-200">{progress.facesInImage}</b>
              </div>
              <div className="bg-zinc-900/60 p-1.5 rounded border border-zinc-800/60 text-center">
                <span>Mắt nhắm: </span>
                <b className={progress.hasClosedEye ? 'text-red-400' : 'text-emerald-400'}>
                  {progress.hasClosedEye ? 'CÓ (Chớp)' : 'Bình thường'}
                </b>
              </div>
              <div className="bg-zinc-900/60 p-1.5 rounded border border-zinc-800/60 text-center">
                <span>Điểm cười: </span>
                <b className="text-amber-400">{progress.smileScore}%</b>
              </div>
            </div>
          </div>
        )}

        {/* Completed Summary */}
        {completedSummary && (
          <div className="bg-emerald-950/30 border border-emerald-500/30 p-4 rounded-xl space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-emerald-400 font-bold text-xs">
                <CheckCircle2 size={16} />
                <span>Kết quả quét hoàn tất ({completedSummary.totalImages} ảnh) — Đã hiển thị thanh lọc nhân vật bên trên App</span>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2 text-xs font-mono">
              <div className="bg-zinc-900/70 p-2 rounded-lg border border-zinc-800">
                <span className="text-zinc-400 text-[10px] block">Tổng số khuôn mặt</span>
                <span className="text-sm font-bold text-blue-400">{completedSummary.totalFaces}</span>
              </div>
              <div className="bg-zinc-900/70 p-2 rounded-lg border border-zinc-800">
                <span className="text-zinc-400 text-[10px] block">Số ảnh mắt nhắm (EAR)</span>
                <span className="text-sm font-bold text-red-400">{completedSummary.closedEyeCount}</span>
              </div>
              <div className="bg-zinc-900/70 p-2 rounded-lg border border-zinc-800">
                <span className="text-zinc-400 text-[10px] block">Số nhân vật gom cụm</span>
                <span className="text-sm font-bold text-purple-400">{completedSummary.clusterCount} người</span>
              </div>
            </div>

            {/* Danh sách nhân vật để bấm chọn trực tiếp trên app */}
            {completedSummary.clusterSummary && Object.keys(completedSummary.clusterSummary).length > 0 && (
              <div className="pt-2 border-t border-emerald-500/20 space-y-1.5">
                <span className="text-[11px] font-bold text-zinc-300 block">
                  🎯 Bấm chọn nhân vật để xem &amp; lọc ảnh ngay trên app:
                </span>
                <div className="flex flex-wrap gap-2 max-h-44 overflow-y-auto pr-1">
                  {Object.entries(completedSummary.clusterSummary).map(([cName, count]) => {
                    const avatar = completedSummary.clusterAvatars?.[cName];
                    return (
                      <button
                        key={cName}
                        onClick={() => {
                          onSelectCluster?.(cName);
                          onClose();
                        }}
                        className="flex items-center gap-2 px-3 py-1.5 bg-zinc-900 hover:bg-purple-900/60 border border-zinc-700 hover:border-purple-400 rounded-xl text-xs font-semibold text-zinc-200 transition-all cursor-pointer shadow-md active:scale-95 group"
                        title={`Bấm để xem ${count} ảnh của ${cName}`}
                      >
                        {avatar ? (
                          <img src={avatar} alt={cName} className="w-8 h-8 rounded-full object-cover border border-purple-400 shadow-sm shrink-0" />
                        ) : (
                          <div className="w-8 h-8 rounded-full bg-purple-900/50 border border-purple-500/40 flex items-center justify-center shrink-0">
                            <Users size={14} className="text-purple-300" />
                          </div>
                        )}
                        <div className="text-left">
                          <span className="block text-zinc-200 group-hover:text-white font-bold">{cName}</span>
                          <span className="text-[10px] font-mono text-purple-300">{count} ảnh</span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Footer Actions */}
        <div className="flex items-center justify-between border-t border-zinc-800 pt-3">
          <button
            onClick={onClose}
            className="px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-zinc-300 rounded-xl text-xs font-semibold transition-colors flex items-center gap-1.5 cursor-pointer"
          >
            {isRunning ? '⚡ Thu nhỏ & Chạy ẩn' : 'Đóng cửa sổ'}
          </button>

          <div className="flex items-center gap-2">
            {isRunning ? (
              <button
                onClick={handleStop}
                className="px-5 py-2.5 bg-red-600 hover:bg-red-500 text-white rounded-xl text-xs font-bold flex items-center gap-2 transition-all shadow-lg shadow-red-500/20"
              >
                <Square size={15} />
                <span>HỦY TIẾN TRÌNH</span>
              </button>
            ) : (
              <button
                onClick={handleStart}
                className="px-6 py-2.5 bg-gradient-to-r from-purple-600 via-indigo-600 to-blue-600 hover:from-purple-500 hover:to-blue-500 text-white rounded-xl text-xs font-black flex items-center gap-2 transition-all shadow-lg shadow-purple-500/30 transform active:scale-95 cursor-pointer"
              >
                <Play size={15} />
                <span>BẮT ĐẦU XỬ LÝ HÀNG LOẠT (GPU ACCELERATED)</span>
              </button>
            )}
          </div>
        </div>

      </div>
    </div>
  );
};
