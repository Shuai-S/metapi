import { useEffect, useState } from 'react';
import { api } from '../../api.js';

/** 低余额阈值的兜底值，与后端 config.notifyBalanceThresholdUsd 的默认值保持一致。 */
export const DEFAULT_LOW_BALANCE_THRESHOLD_USD = 1;

/** 非负数才认，非法/负数回退默认阈值。 */
export function normalizeLowBalanceThreshold(value: unknown): number {
  const threshold = Number(value);
  if (!Number.isFinite(threshold) || threshold < 0) return DEFAULT_LOW_BALANCE_THRESHOLD_USD;
  return threshold;
}

/** 余额低于阈值才算低余额；非数字余额（未刷新/不支持）不参与判定。 */
export function isLowBalanceAmount(balance: unknown, threshold: number): boolean {
  if (balance === null || balance === undefined || balance === '') return false;
  const amount = Number(balance);
  if (!Number.isFinite(amount)) return false;
  return amount < normalizeLowBalanceThreshold(threshold);
}

/**
 * 读取「低余额告警阈值（USD）」运行时设置，供连接列表标红与低余额筛选用。
 * 读取失败或字段缺失时回退 DEFAULT_LOW_BALANCE_THRESHOLD_USD，不让列表因为设置接口故障而变灰。
 */
export function useLowBalanceThreshold(): number {
  const [threshold, setThreshold] = useState(DEFAULT_LOW_BALANCE_THRESHOLD_USD);
  useEffect(() => {
    let cancelled = false;
    void api.getOperationsSettings()
      .then((settings) => {
        if (cancelled) return;
        setThreshold(normalizeLowBalanceThreshold(settings?.notifyBalanceThresholdUsd));
      })
      .catch(() => {
        // 设置读不到时沿用默认阈值。
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return threshold;
}