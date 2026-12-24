using System;
using System.Collections.Generic;

namespace Sitrep.Host
{
    /// <summary>One engine of a craft, as far as the stock delta-v figures follow from it.</summary>
    public readonly struct StagingEngine
    {
        public StagingEngine(uint part, bool ignited, double thrustLimit, bool counted)
        {
            Part = part;
            Ignited = ignited;
            ThrustLimit = thrustLimit;
            Counted = counted;
        }

        public uint Part { get; }
        public bool Ignited { get; }

        /// <summary>The thrust limiter, in percent.</summary>
        public double ThrustLimit { get; }

        /// <summary>Whether the engine is included in the game's delta-v figures.</summary>
        public bool Counted { get; }
    }

    /// <summary>What one part holds of one resource.</summary>
    public readonly struct StagingTank
    {
        public StagingTank(uint part, string resource, double amount, double max, bool flows)
        {
            Part = part;
            Resource = resource;
            Amount = amount;
            Max = max;
            Flows = flows;
        }

        public uint Part { get; }
        public string Resource { get; }
        public double Amount { get; }
        public double Max { get; }

        /// <summary>Whether the tank is unlocked.</summary>
        public bool Flows { get; }
    }

    /// <summary>
    /// What a craft's stage delta-v figures follow from: its parts and the stage each is
    /// in, its engines and its tanks. Read alike off a loaded craft and a saved one, so
    /// the two compare.
    /// </summary>
    public sealed class StagingFacts
    {
        public int CurrentStage { get; set; }

        /// <summary>Whether the craft is inside an atmosphere, which is when the game counts its engines at sea level.</summary>
        public bool InAir { get; set; }

        public string? Body { get; set; }

        /// <summary>The stage of each part, by flight id.</summary>
        public Dictionary<uint, int> Parts { get; } = new Dictionary<uint, int>();

        public List<StagingEngine> Engines { get; } = new List<StagingEngine>();
        public List<StagingTank> Tanks { get; } = new List<StagingTank>();
    }

    /// <summary>
    /// The rest of what a craft's stage figures follow from, compared only to say that figures
    /// read now were also true at an earlier reading. Read alike off a loaded craft and a saved one.
    /// </summary>
    public sealed class StagingProof
    {
        /// <summary>The mass of each part with what it holds, in tonnes, by flight id.</summary>
        public Dictionary<uint, double> Masses { get; } = new Dictionary<uint, double>();

        /// <summary>The saved settings of the parts that decide how fuel flows, which mode an engine is in and what a stage drops.</summary>
        public Dictionary<string, string> Settings { get; } = new Dictionary<string, string>(StringComparer.Ordinal);

        /// <summary>Whether an engine is running, when how long a stage lasts follows the throttle.</summary>
        public bool Burning { get; set; }
    }

    /// <summary>The stage figures of a craft at an earlier reading of it, shown to have been true then.</summary>
    public sealed class ProvedFigures
    {
        public ProvedFigures(string vesselId, double ut, Dictionary<string, object?> figures)
        {
            VesselId = vesselId;
            Ut = ut;
            Figures = figures;
        }

        public string VesselId { get; }
        public double Ut { get; }
        public Dictionary<string, object?> Figures { get; }
    }

    /// <summary>A finished stage simulation: the raw figures, the resources the engines burn, and the parts of each stage.</summary>
    public sealed class StageSimulation
    {
        public StageSimulation(Dictionary<string, object?> figures, IEnumerable<string> propellants, IReadOnlyDictionary<int, IReadOnlyList<uint>> partsByStage)
        {
            Figures = figures;
            Propellants = new HashSet<string>(propellants, StringComparer.Ordinal);
            PartsByStage = partsByStage;
        }

        public Dictionary<string, object?> Figures { get; }
        public HashSet<string> Propellants { get; }
        public IReadOnlyDictionary<int, IReadOnlyList<uint>> PartsByStage { get; }
    }
}
