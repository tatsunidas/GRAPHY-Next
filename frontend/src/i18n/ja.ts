/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// キーは、先頭の語の名前のファイル（ja/<先頭の語>.ts）に書く。ここには文言を書かない。
// 新しい先頭の語を足すときだけ、下に import と展開を 1 行ずつ足す。
import k_album from "./ja/album";
import k_align from "./ja/align";
import k_anon from "./ja/anon";
import k_app from "./ja/app";
import k_assistant from "./ja/assistant";
import k_autoSend from "./ja/autoSend";
import k_bone from "./ja/bone";
import k_centerline from "./ja/centerline";
import k_cfm from "./ja/cfm";
import k_cine from "./ja/cine";
import k_cine2 from "./ja/cine2";
import k_common from "./ja/common";
import k_computeJobs from "./ja/computeJobs";
import k_inference from "./ja/inference";
import k_concat from "./ja/concat";
import k_maskPhase from "./ja/maskPhase";
import k_consent from "./ja/consent";
import k_curvedMpr from "./ja/curvedMpr";
import k_cut from "./ja/cut";
import k_cutseg from "./ja/cutseg";
import k_dbImport from "./ja/dbImport";
import k_dbTransfer from "./ja/dbTransfer";
import k_dbadmin from "./ja/dbadmin";
import k_dbnotice from "./ja/dbnotice";
import k_doc from "./ja/doc";
import k_dose from "./ja/dose";
import k_rtdose from "./ja/rtdose";
import k_rtimage from "./ja/rtimage";
import k_rtplan from "./ja/rtplan";
import k_dsa from "./ja/dsa";
import k_emr from "./ja/emr";
import k_endo from "./ja/endo";
import k_export from "./ja/export";
import k_externalOpen from "./ja/externalOpen";
import k_facility from "./ja/facility";
import k_field from "./ja/field";
import k_filterImg from "./ja/filterImg";
import k_filterLayer from "./ja/filterLayer";
import k_fourier from "./ja/fourier";
import k_fusion from "./ja/fusion";
import k_fusioncalc from "./ja/fusioncalc";
import k_geometry3d from "./ja/geometry3d";
import k_glam from "./ja/glam";
import k_guest from "./ja/guest";
import k_help from "./ja/help";
import k_histogram from "./ja/histogram";
import k_ibsi from "./ja/ibsi";
import k_imgExport from "./ja/imgExport";
import k_importWatch from "./ja/importWatch";
import k_instance from "./ja/instance";
import k_ivus from "./ja/ivus";
import k_keyImage from "./ja/keyImage";
import k_legend from "./ja/legend";
import k_levelset from "./ja/levelset";
import k_listCol from "./ja/listCol";
import k_log from "./ja/log";
import k_lutEditor from "./ja/lutEditor";
import k_main from "./ja/main";
import k_maskPersist from "./ja/maskPersist";
import k_measure from "./ja/measure";
import k_meshQuality from "./ja/meshQuality";
import k_meshRepair from "./ja/meshRepair";
import k_mobile from "./ja/mobile";
import k_movieExport from "./ja/movieExport";
import k_mpr from "./ja/mpr";
import k_mqc from "./ja/mqc";
import k_nifti from "./ja/nifti";
import k_niftiExport from "./ja/niftiExport";
import k_nondicom from "./ja/nondicom";
import k_notice from "./ja/notice";
import k_openConcat from "./ja/openConcat";
import k_openPhases from "./ja/openPhases";
import k_openRange from "./ja/openRange";
import k_overlay from "./ja/overlay";
import k_page from "./ja/page";
import k_patientMatch from "./ja/patientMatch";
import k_petCalibration from "./ja/petCalibration";
import k_pickSeries from "./ja/pickSeries";
import k_pluginCall from "./ja/pluginCall";
import k_pluginCompute from "./ja/pluginCompute";
import k_pluginMicroscopy from "./ja/pluginMicroscopy";
import k_pluginNet from "./ja/pluginNet";
import k_pluginNifti from "./ja/pluginNifti";
import k_pluginVideo from "./ja/pluginVideo";
import k_pluginWindow from "./ja/pluginWindow";
import k_pluginmgr from "./ja/pluginmgr";
import k_prefetch from "./ja/prefetch";
import k_print from "./ja/print";
import k_qlv from "./ja/qlv";
import k_qr from "./ja/qr";
import k_qrProbe from "./ja/qrProbe";
import k_radiomics from "./ja/radiomics";
import k_raw from "./ja/raw";
import k_recipe from "./ja/recipe";
import k_recvAnon from "./ja/recvAnon";
import k_refPoint from "./ja/refPoint";
import k_registration from "./ja/registration";
import k_regvolume from "./ja/regvolume";
import k_volumeSpacing from "./ja/volumeSpacing";
import k_renderenv from "./ja/renderenv";
import k_report from "./ja/report";
import k_reportManager from "./ja/reportManager";
import k_operator from "./ja/operator";
import k_aiReview from "./ja/aiReview";
import k_aiModels from "./ja/aiModels";
import k_findings from "./ja/findings";
import k_resample from "./ja/resample";
import k_resource from "./ja/resource";
import k_restartNotice from "./ja/restartNotice";
import k_retention from "./ja/retention";
import k_roi from "./ja/roi";
import k_roiCompare from "./ja/roiCompare";
import k_roiFeat from "./ja/roiFeat";
import k_roiMgr from "./ja/roiMgr";
import k_roiOps from "./ja/roiOps";
import k_roiRules from "./ja/roiRules";
import k_roiSeries from "./ja/roiSeries";
import k_roiStats from "./ja/roiStats";
import k_saveSc from "./ja/saveSc";
import k_sc from "./ja/sc";
import k_scene3d from "./ja/scene3d";
import k_scissors from "./ja/scissors";
import k_selftest from "./ja/selftest";
import k_send from "./ja/send";
import k_series from "./ja/series";
import k_seriesext from "./ja/seriesext";
import k_settings from "./ja/settings";
import k_share from "./ja/share";
import k_slicer from "./ja/slicer";
import k_sr from "./ja/sr";
import k_stitch from "./ja/stitch";
import k_storage from "./ja/storage";
import k_study from "./ja/study";
import k_suv from "./ja/suv";
import k_system from "./ja/system";
import k_tagedit from "./ja/tagedit";
import k_tagext from "./ja/tagext";
import k_tagview from "./ja/tagview";
import k_textAnnotation from "./ja/textAnnotation";
import k_texture from "./ja/texture";
import k_threshold from "./ja/threshold";
import k_timi from "./ja/timi";
import k_toolbar from "./ja/toolbar";
import k_toolbarCustom from "./ja/toolbarCustom";
import k_undo from "./ja/undo";
import k_urlImport from "./ja/urlImport";
import k_usage from "./ja/usage";
import k_vcut from "./ja/vcut";
import k_vessel from "./ja/vessel";
import k_vi from "./ja/vi";
import k_video from "./ja/video";
import k_viewer from "./ja/viewer";
import k_viewer2d from "./ja/viewer2d";
import k_priorCompare from "./ja/priorCompare";
import k_viewer3d from "./ja/viewer3d";
import k_virtualEndo from "./ja/virtualEndo";
import k_volume from "./ja/volume";
import k_volumeDepth from "./ja/volumeDepth";
import k_wand from "./ja/wand";
import k_wheelDiag from "./ja/wheelDiag";
import k_window from "./ja/window";
import k_wlPreset from "./ja/wlPreset";
import k_wlSource from "./ja/wlSource";
import k_modalityLut from "./ja/modalityLut";
import k_xa from "./ja/xa";
import k_xa3d from "./ja/xa3d";
import k_xadsa from "./ja/xadsa";
import k_xatrack from "./ja/xatrack";

export const ja: Record<string, string> = {
  ...k_album,
  ...k_align,
  ...k_anon,
  ...k_app,
  ...k_assistant,
  ...k_autoSend,
  ...k_bone,
  ...k_centerline,
  ...k_cfm,
  ...k_cine,
  ...k_cine2,
  ...k_common,
  ...k_computeJobs,
  ...k_inference,
  ...k_concat,
  ...k_maskPhase,
  ...k_consent,
  ...k_curvedMpr,
  ...k_cut,
  ...k_cutseg,
  ...k_dbImport,
  ...k_dbTransfer,
  ...k_dbadmin,
  ...k_dbnotice,
  ...k_doc,
  ...k_dose,
  ...k_rtdose,
  ...k_rtimage,
  ...k_rtplan,
  ...k_dsa,
  ...k_emr,
  ...k_endo,
  ...k_export,
  ...k_externalOpen,
  ...k_facility,
  ...k_field,
  ...k_filterImg,
  ...k_filterLayer,
  ...k_fourier,
  ...k_fusion,
  ...k_fusioncalc,
  ...k_geometry3d,
  ...k_glam,
  ...k_guest,
  ...k_help,
  ...k_histogram,
  ...k_ibsi,
  ...k_imgExport,
  ...k_importWatch,
  ...k_instance,
  ...k_ivus,
  ...k_keyImage,
  ...k_legend,
  ...k_levelset,
  ...k_listCol,
  ...k_log,
  ...k_lutEditor,
  ...k_main,
  ...k_maskPersist,
  ...k_measure,
  ...k_meshQuality,
  ...k_meshRepair,
  ...k_mobile,
  ...k_movieExport,
  ...k_mpr,
  ...k_mqc,
  ...k_nifti,
  ...k_niftiExport,
  ...k_nondicom,
  ...k_notice,
  ...k_openConcat,
  ...k_openPhases,
  ...k_openRange,
  ...k_overlay,
  ...k_page,
  ...k_patientMatch,
  ...k_petCalibration,
  ...k_pickSeries,
  ...k_pluginCall,
  ...k_pluginCompute,
  ...k_pluginMicroscopy,
  ...k_pluginNet,
  ...k_pluginNifti,
  ...k_pluginVideo,
  ...k_pluginWindow,
  ...k_pluginmgr,
  ...k_prefetch,
  ...k_print,
  ...k_qlv,
  ...k_qr,
  ...k_qrProbe,
  ...k_radiomics,
  ...k_raw,
  ...k_recipe,
  ...k_recvAnon,
  ...k_refPoint,
  ...k_registration,
  ...k_regvolume,
  ...k_volumeSpacing,
  ...k_renderenv,
  ...k_report,
  ...k_reportManager,
  ...k_operator,
  ...k_aiReview,
  ...k_aiModels,
  ...k_findings,
  ...k_resample,
  ...k_resource,
  ...k_restartNotice,
  ...k_retention,
  ...k_roi,
  ...k_roiCompare,
  ...k_roiFeat,
  ...k_roiMgr,
  ...k_roiOps,
  ...k_roiRules,
  ...k_roiSeries,
  ...k_roiStats,
  ...k_saveSc,
  ...k_sc,
  ...k_scene3d,
  ...k_scissors,
  ...k_selftest,
  ...k_send,
  ...k_series,
  ...k_seriesext,
  ...k_settings,
  ...k_share,
  ...k_slicer,
  ...k_sr,
  ...k_stitch,
  ...k_storage,
  ...k_study,
  ...k_suv,
  ...k_system,
  ...k_tagedit,
  ...k_tagext,
  ...k_tagview,
  ...k_textAnnotation,
  ...k_texture,
  ...k_threshold,
  ...k_timi,
  ...k_toolbar,
  ...k_toolbarCustom,
  ...k_undo,
  ...k_urlImport,
  ...k_usage,
  ...k_vcut,
  ...k_vessel,
  ...k_vi,
  ...k_video,
  ...k_viewer,
  ...k_viewer2d,
  ...k_priorCompare,
  ...k_viewer3d,
  ...k_virtualEndo,
  ...k_volume,
  ...k_volumeDepth,
  ...k_wand,
  ...k_wheelDiag,
  ...k_window,
  ...k_wlPreset,
  ...k_wlSource,
  ...k_modalityLut,
  ...k_xa,
  ...k_xa3d,
  ...k_xadsa,
  ...k_xatrack,
};
