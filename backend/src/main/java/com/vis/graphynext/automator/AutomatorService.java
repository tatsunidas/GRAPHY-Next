/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.automator;

import com.vis.graphynext.dicom.store.DicomInstance;
import com.vis.graphynext.dicom.store.DicomInstanceRepository;
import com.vis.graphynext.dicom.store.StorageLayout;
import com.vis.graphynext.importer.ImportWatchRepository;
import com.vis.graphynext.report.ReportRepository;
import com.vis.graphynext.plugin.store.PluginDocumentRepository;
import com.vis.graphynext.endopath.EndoPathRepository;
import com.vis.graphynext.roi.RoiDocumentRepository;
import com.vis.graphynext.roi.RoiMaskDocumentRepository;
import com.vis.graphynext.settings.SettingsService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

/**
 * automator（自律検証ツール）専用のDBリセット。{@link AutomatorController} からのみ呼ばれ、
 * 呼び出し口は {@code GRAPHY_AUTOMATOR=1} が設定されているときだけ有効化される
 * （{@link AutomatorController} の {@code @ConditionalOnProperty} 参照）。
 *
 * <p>削除対象は「患者に属するデータ」全部。ROI（幾何注釈）の保存も症例データなので含める
 * （含めないと、次の検証で前回の ROI が復元されてテストが前の実行に汚染される。実際に踏んだ）。
 *
 * <p>H2 ファイルを OS レベルで削除する（プロセス再起動を要する）方式ではなく、実行中の JVM 内で
 * リポジトリ経由の全削除に留める。理由: (1) H2 は {@code AUTO_SERVER=TRUE} でファイルロックを持つため、
 * Windows ではプロセスを止めてからでないと安全に削除できずレースが起きやすい、(2) プロセス再起動無しで
 * automator のドライバ（Playwright セッション）を維持できる、(3) desktop/web の CWD 差異
 * （{@code desktop/data} / {@code backend/data} / {@code /data}）を automator 側で分岐する必要が無い。
 */
@Service
public class AutomatorService {

    private static final Logger log = LoggerFactory.getLogger(AutomatorService.class);

    private final DicomInstanceRepository dicomRepo;
    private final ReportRepository reportRepo;
    private final RoiDocumentRepository roiRepo;
    private final RoiMaskDocumentRepository roiMaskRepo;
    private final EndoPathRepository endoPathRepo;
    private final PluginDocumentRepository pluginRepo;
    private final SettingsService settings;
    private final ImportWatchRepository importWatchRepo;
    private final StorageLayout layout;
    private final com.vis.graphynext.dbadmin.hidden.StudyHiddenRepository hiddenRepo;

    public AutomatorService(
            DicomInstanceRepository dicomRepo,
            ReportRepository reportRepo,
            RoiDocumentRepository roiRepo,
            RoiMaskDocumentRepository roiMaskRepo,
            EndoPathRepository endoPathRepo,
            PluginDocumentRepository pluginRepo,
            SettingsService settings,
            StorageLayout layout,
            ImportWatchRepository importWatchRepo,
            com.vis.graphynext.dbadmin.hidden.StudyHiddenRepository hiddenRepo) {
        this.hiddenRepo = hiddenRepo;
        this.layout = layout;
        this.importWatchRepo = importWatchRepo;
        this.dicomRepo = dicomRepo;
        this.reportRepo = reportRepo;
        this.roiRepo = roiRepo;
        this.roiMaskRepo = roiMaskRepo;
        this.endoPathRepo = endoPathRepo;
        this.pluginRepo = pluginRepo;
        this.settings = settings;
    }

    public record ResetResult(
            int deletedInstances,
            int deletedReports,
            int deletedRoiDocuments,
            int deletedPluginDocuments,
            int deletedXaCalibrations) {
    }

    /**
     * 症例データ（DICOMインスタンス索引＋実ファイル、レポート、ROI 保存、プラグイン保存領域、
     * <b>XA の空間校正</b>、手入力の画素の間隔、監視取り込みの台帳）を全削除する。環境設定(Setting)は原則対象外だが、
     * <b>{@code xa.calibration.*} だけは症例に紐づくデータなので消す</b>。
     *
     * <p>🚨 消し残すと<b>前の実行で確定した校正が次の実行に効く</b>——
     * 「未校正なら px 表示」の検証が黙って通り、**検証が嘘になる**（ROI 保存で実際に踏んだ形）。
     *
     * <p><b>プラグイン保存領域も消す。</b> 消し残すと「症例を消したのに評価記録が残る」状態になり、
     * 検証では前回の実行の記録が次の実行に混ざる（ROI 保存で実際に起きた）。
     */
    @Transactional
    public ResetResult reset() {
        return reset(false);
    }

    /**
     * @param keepPluginStore true なら、プラグイン保存領域（H8）だけ消さない（他は従来どおり全部消す）。
     *     プラグインの「解析状態の保存と再開」を、検証用ランチャーの起動をまたいで確かめるため。
     *     症例（DICOM）は消すので、保存側の鍵（検査 UID・シリーズ UID・患者キー）が同じ症例を取り込み直したときだけ、保存が見つかる。
     */
    @Transactional
    public ResetResult reset(boolean keepPluginStore) {
        List<DicomInstance> instances = dicomRepo.findAll();
        for (DicomInstance inst : instances) {
            Path file = layout.resolveForWrite(inst);
            if (file != null) {
                try {
                    Files.deleteIfExists(file);
                    layout.pruneEmptyDirs(file);
                    layout.notifyChanged(file);
                } catch (Exception e) {
                    log.warn("[automator] ファイル削除に失敗: {} ({})", inst.getUri(), e.toString());
                }
            }
        }
        dicomRepo.deleteAll(instances);
        hiddenRepo.deleteAll();

        long reportCount = reportRepo.count();
        reportRepo.deleteAll();

        long roiCount = roiRepo.count();
        roiRepo.deleteAll();

        // 塗り ROI（別テーブル）も消す。残すと次の実行の復元に前回のマスクが混ざる。
        long roiMaskCount = roiMaskRepo.count();
        roiMaskRepo.deleteAll();
        // 仮想内視鏡の経路（シリーズ単位）も消す。残すと、同じシリーズを開いた次の実行に前回の経路が戻る。
        endoPathRepo.deleteAll();

        long pluginCount = keepPluginStore ? 0 : pluginRepo.count();
        if (!keepPluginStore) pluginRepo.deleteAll();

        int calibCount = settings.deleteByPrefix(SettingsService.XA_CALIBRATION_PREFIX);

        // 手入力の画素の間隔も症例に紐づく。残すと、次の実行で入力の窓が出ずに通る。
        settings.deleteByPrefix(SettingsService.MANUAL_SPACING_PREFIX);

        // プラグインの通信先の同意も消す。残すと、次の実行で確認が出ないまま通信が通り、「同意が要る」検査が空振りする。
        // プラグイン全体の設定は、患者ごとの保存領域と同じ扱い（keepPluginStore で残す）。
        settings.deleteByPrefix(com.vis.graphynext.plugin.net.PluginNetService.CONSENT_PREFIX);
        if (!keepPluginStore) {
            settings.deleteByPrefix(com.vis.graphynext.plugin.data.PluginDataController.SETTINGS_PREFIX);
        }

        // 監視取り込みの設定と台帳も消す。消し残すと前の実行で有効にした監視が次の実行で動き、台帳が
        // 「取り込み済み」と覚えたままになって、検証の結果が前の実行に汚染される（実際に踏んだ形）。
        int watchSettings = settings.deleteByPrefix(SettingsService.IMPORT_WATCH_PREFIX);
        long watchLedger = importWatchRepo.count();
        importWatchRepo.deleteAll();

        log.info("[automator] reset: instances={}, reports={}, roiDocuments={}, roiMasks={}, pluginDocuments={}, "
                + "xaCalibrations={}, importWatchSettings={}, importWatchLedger={}",
                instances.size(), reportCount, roiCount, roiMaskCount, pluginCount, calibCount, watchSettings, watchLedger);
        return new ResetResult(
                instances.size(), (int) reportCount, (int) roiCount, (int) pluginCount, calibCount);
    }
}
