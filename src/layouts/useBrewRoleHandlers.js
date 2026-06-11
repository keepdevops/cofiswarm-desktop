import { useCallback } from 'react';
import { PROFILE_CUSTOM } from '../components/SwarmConfig.helpers';
import { getProfileRoles, chooseModelForRole } from '../components/SwarmConfig.layoutHelpers';
import { fitProfileRoster, profileTargetRatio } from '../components/SwarmConfig.profileFit';
import { resolveSlotLayout } from '../components/slotLayouts';

export function useBrewRoleHandlers({
  roles, models, engine, engineModels, profileThresholds,
  hostMemory, activeMode, activeAgents, onProfileFit,
  setEngine, setRoles, setSelected, setRoleModels, setActiveProfile,
}) {
  // Drop any per-server `parallel` overrides (written onto roles by the
  // Slots/server inputs) when a preset or slot layout rebuilds the roster, so a
  // stale override doesn't ride along into the next deploy.
  const clearParallelOverrides = useCallback(() => {
    setRoles(prev => prev.map(r => (r.parallel === undefined ? r : { ...r, parallel: undefined })));
  }, [setRoles]);
  const pickModelForRole = useCallback((roleName) => {
    const role = roles.find(r => r.name === roleName);
    const back = role?.engine || role?.backend || engine;
    const cands = models.filter(m => m.backend === back).length
      ? models.filter(m => m.backend === back) : engineModels;
    return chooseModelForRole(roleName, cands);
  }, [roles, models, engine, engineModels]);

  const handleEngineChange = useCallback(id => {
    setEngine(id);
    setSelected(new Set());
    setRoleModels({});
    setActiveProfile(PROFILE_CUSTOM);
  }, [setEngine, setSelected, setRoleModels, setActiveProfile]);

  const toggleRole = useCallback(name => {
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(name)) {
        next.delete(name);
      } else {
        next.add(name);
        const path = chooseModelForRole(name, models.filter(m => {
          const role = roles.find(r => r.name === name);
          const back = role?.engine || role?.backend || engine;
          return m.backend === back;
        }));
        if (path) setRoleModels(rm => ({ ...rm, [name]: path }));
      }
      return next;
    });
    setActiveProfile(PROFILE_CUSTOM);
  }, [models, roles, engine, setSelected, setRoleModels, setActiveProfile]);

  const setModel = useCallback((name, model) => {
    setRoleModels(prev => ({ ...prev, [name]: model }));
    setActiveProfile(PROFILE_CUSTOM);
  }, [setRoleModels, setActiveProfile]);

  const selectAllRoles = useCallback(() => {
    const nextModels = {};
    roles.forEach(r => {
      const path = chooseModelForRole(r.name, models.filter(m => {
        const back = r.engine || r.backend || engine;
        return m.backend === back;
      }));
      if (path) nextModels[r.name] = path;
    });
    setRoleModels(prev => ({ ...prev, ...nextModels }));
    setSelected(new Set(roles.map(r => r.name)));
    setActiveProfile(PROFILE_CUSTOM);
  }, [roles, models, engine, setRoleModels, setSelected, setActiveProfile]);

  const clearAllRoles = useCallback(() => {
    setSelected(new Set());
    setActiveProfile(PROFILE_CUSTOM);
  }, [setSelected, setActiveProfile]);

  // reset is the useDeploy reset — passed by caller to sync deploy state on profile change.
  const applyProfile = useCallback((profileId, reset) => {
    if (profileId === PROFILE_CUSTOM) { setActiveProfile(PROFILE_CUSTOM); onProfileFit?.(null); return; }
    const roleMap   = new Map(roles.map(r => [r.name, r]));
    const ctxMap    = Object.fromEntries(roles.map(r => [r.name, r.context ?? 0]));
    const roleNames = getProfileRoles(profileId, roles.map(r => r.name), ctxMap, profileThresholds);
    const picked    = roleNames.filter(n => roleMap.has(n));
    const nextModels = {};
    for (const rn of picked) {
      const role = roleMap.get(rn);
      const back = role?.engine || role?.backend || engine;
      const cands = models.filter(m => m.backend === back).length
        ? models.filter(m => m.backend === back)
        : models.filter(m => m.backend === engine);
      const path = chooseModelForRole(rn, cands);
      if (path) nextModels[rn] = path;
    }
    // Make the roster fit host RAM (downsize models, then trim) so deploy won't OOM.
    const fit = fitProfileRoster({
      picked, roleModels: nextModels, roles, models, hostMemory, activeMode,
      deployedAgents: activeAgents, targetRatio: profileTargetRatio(profileId),
    });
    clearParallelOverrides();
    setSelected(fit.selected);
    setRoleModels(fit.roleModels);
    setActiveProfile(profileId);
    onProfileFit?.({
      profileId,
      agents: fit.selected.size,
      downsized: fit.downsized,
      trimmed: fit.trimmed,
      projectedGb: fit.projectedGb,
      ramTotalGb: fit.ramTotalGb,
    });
    reset?.();
  }, [roles, models, engine, profileThresholds, hostMemory, activeMode, activeAgents, onProfileFit,
      clearParallelOverrides, setSelected, setRoleModels, setActiveProfile]);

  // Apply a benchmarked slot layout (6-model spread vs 3-model consolidated) by
  // assigning each role a fixed model. Reuses the selected/roleModels/activeProfile
  // path so the toggle highlights via activeProfile and the Memory Estimate updates.
  const applySlotLayout = useCallback((layoutId, reset) => {
    const { selected, roleModels, parallel } = resolveSlotLayout(layoutId, roles, models);
    // A layout reassigns models, so a role's old port no longer matches its new
    // model — clear the port on selected roles so the proxy regroups by model and
    // assigns fresh ports (keeping stale ports collides: two models on one port →
    // "Port N assigned to incompatible servers"). Also apply the layout's slot
    // caps and drop stale parallel overrides (undefined ⇒ auto, dropped by JSON).
    setRoles(prev => prev.map(r => {
      if (!selected.has(r.name)) {
        return r.parallel === undefined ? r : { ...r, parallel: undefined };
      }
      return { ...r, parallel: parallel[r.name], port: undefined };
    }));
    setSelected(selected);
    setRoleModels(roleModels);
    setActiveProfile(layoutId);
    onProfileFit?.(null);
    reset?.();
  }, [roles, models, setRoles, setSelected, setRoleModels, setActiveProfile, onProfileFit]);

  return {
    pickModelForRole, handleEngineChange, toggleRole,
    setModel, selectAllRoles, clearAllRoles, applyProfile, applySlotLayout,
  };
}
