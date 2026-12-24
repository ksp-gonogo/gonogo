using System.Collections.Generic;
using System.Globalization;
using Sitrep.Host;

namespace Gonogo.KSP
{
    /// <summary>
    /// What a craft's stage delta-v follows from (see <see cref="StagingFacts"/>), off its live
    /// parts when it is loaded and off its saved snapshot when it is not.
    /// </summary>
    internal static class StagingFactsReader
    {
        /// <summary>Null for a craft that has neither parts nor a snapshot to read.</summary>
        public static StagingFacts? Of(Vessel vessel)
        {
            var facts = vessel.loaded ? OfLoaded(vessel) : OfSaved(vessel);
            if (facts == null)
            {
                return null;
            }
            var body = vessel.mainBody;
            facts.Body = body != null ? body.bodyName : null;
            facts.InAir = body != null && body.atmosphere && vessel.altitude < body.atmosphereDepth;
            return facts;
        }

        /// <summary>The resources the craft's engines burn. One with no mass, or that the game leaves out of an engine's efficiency such as intake air, changes no figure.</summary>
        public static HashSet<string> Propellants(Vessel vessel)
        {
            var names = new HashSet<string>();
            foreach (var engine in vessel.FindPartModulesImplementing<ModuleEngines>())
            {
                if (engine == null || engine.propellants == null)
                {
                    continue;
                }
                foreach (var propellant in engine.propellants)
                {
                    if (propellant != null && !propellant.ignoreForIsp && propellant.resourceDef != null && propellant.resourceDef.density > 0)
                    {
                        names.Add(propellant.name);
                    }
                }
            }
            return names;
        }

        private static StagingFacts? OfLoaded(Vessel vessel)
        {
            if (vessel.parts == null || vessel.parts.Count == 0)
            {
                return null;
            }
            var facts = new StagingFacts { CurrentStage = vessel.currentStage };
            foreach (var part in vessel.parts)
            {
                if (part == null)
                {
                    continue;
                }
                facts.Parts[part.flightID] = part.inverseStage;
                foreach (PartModule module in part.Modules)
                {
                    if (module is ModuleEngines engine)
                    {
                        facts.Engines.Add(new StagingEngine(part.flightID, engine.EngineIgnited, engine.thrustPercentage, engine.includeinDVCalcs));
                    }
                }
                /* By index: this reads every part once a sample, and the list's own enumerator allocates for each. */
                var tanks = part.Resources;
                for (var i = 0; i < tanks.Count; i++)
                {
                    var tank = tanks[i];
                    if (tank != null && !string.IsNullOrEmpty(tank.resourceName))
                    {
                        facts.Tanks.Add(new StagingTank(part.flightID, tank.resourceName, tank.amount, tank.maxAmount, tank.flowState));
                    }
                }
            }
            return facts;
        }

        private static StagingFacts? OfSaved(Vessel vessel)
        {
            var saved = vessel.protoVessel;
            if (saved?.protoPartSnapshots == null || saved.protoPartSnapshots.Count == 0)
            {
                return null;
            }
            var facts = new StagingFacts { CurrentStage = saved.stage };
            foreach (var part in saved.protoPartSnapshots)
            {
                if (part == null)
                {
                    continue;
                }
                facts.Parts[part.flightID] = part.inverseStageIndex;
                foreach (var module in part.modules)
                {
                    if (SavedPartReads.Engine(part.flightID, module?.moduleValues) is StagingEngine engine)
                    {
                        facts.Engines.Add(engine);
                    }
                }
                foreach (var tank in part.resources)
                {
                    if (tank != null && !string.IsNullOrEmpty(tank.resourceName))
                    {
                        facts.Tanks.Add(new StagingTank(part.flightID, tank.resourceName, tank.amount, tank.maxAmount, tank.flowState));
                    }
                }
            }
            return facts;
        }

        /// <summary>
        /// The rest of what the craft's stage figures follow from: each part's mass and the settings of
        /// its modules. Null where <see cref="Of"/> is.
        /// </summary>
        public static StagingProof? Proof(Vessel vessel) => vessel.loaded ? ProofOfLoaded(vessel) : ProofOfSaved(vessel);

        private static StagingProof? ProofOfLoaded(Vessel vessel)
        {
            if (vessel.parts == null || vessel.parts.Count == 0)
            {
                return null;
            }
            var proof = new StagingProof();
            var throttled = vessel.ctrlState != null && vessel.ctrlState.mainThrottle > 0;
            foreach (var part in vessel.parts)
            {
                if (part == null)
                {
                    continue;
                }
                var mass = (double)part.mass;
                for (var i = 0; i < part.Resources.Count; i++)
                {
                    mass += MassOf(part.Resources[i]?.resourceName, part.Resources[i]?.amount ?? 0);
                }
                proof.Masses[part.flightID] = mass;
                AddPriority(proof, part.flightID, part.resourcePriorityOffset);
                for (var place = 0; place < part.Modules.Count; place++)
                {
                    var module = part.Modules[place];
                    if (module == null)
                    {
                        continue;
                    }
                    proof.Burning |= module is ModuleEngines { EngineIgnited: true } engine && (throttled || engine.throttleLocked || engine.independentThrottle);
                    foreach (var name in SavedPartReads.StagingSettings)
                    {
                        var field = module.Fields[name];
                        if (field != null && field.isPersistant)
                        {
                            proof.Settings[SavedPartReads.StagingSettingKey(part.flightID, place, name)] = SavedPartReads.StagingSetting(field.GetValue(module));
                        }
                    }
                }
            }
            return proof;
        }

        private static StagingProof? ProofOfSaved(Vessel vessel)
        {
            var saved = vessel.protoVessel;
            if (saved?.protoPartSnapshots == null || saved.protoPartSnapshots.Count == 0)
            {
                return null;
            }
            var proof = new StagingProof();
            foreach (var part in saved.protoPartSnapshots)
            {
                if (part == null)
                {
                    continue;
                }
                var mass = (double)part.mass;
                foreach (var tank in part.resources)
                {
                    mass += MassOf(tank?.resourceName, tank?.amount ?? 0);
                }
                proof.Masses[part.flightID] = mass;
                AddPriority(proof, part.flightID, part.resourcePriorityOffset);
                for (var place = 0; place < part.modules.Count; place++)
                {
                    SavedPartReads.AddStagingSettings(proof.Settings, part.flightID, place, part.modules[place]?.moduleValues);
                }
            }
            return proof;
        }

        private static void AddPriority(StagingProof proof, uint part, int offset) =>
            proof.Settings[part.ToString(CultureInfo.InvariantCulture) + " resourcePriorityOffset"] = offset.ToString(CultureInfo.InvariantCulture);

        private static double MassOf(string? resource, double amount)
        {
            var definition = string.IsNullOrEmpty(resource) ? null : PartResourceLibrary.Instance?.GetDefinition(resource);
            return definition == null ? 0 : amount * definition.density;
        }
    }
}
