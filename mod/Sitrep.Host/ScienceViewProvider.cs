using System;
using System.Collections.Generic;
using Sitrep.Contract;

namespace Sitrep.Host
{
    /// <summary>
    /// KSP-free mapping logic for the <c>science.*</c> channels. Each builder
    /// returns the channel's typed entries (<see cref="ExperimentEntry"/> and its
    /// siblings). Reads
    /// <c>Values["science"]["experiments"/"instruments"/"lab"/"sensors"/
    /// "experimentBreakdown"]</c> (<c>Gonogo.KSP.KspHost.BuildScience</c>'s raw
    /// dict) and republishes each sub-group through <see cref="SnapshotDict"/>'s
    /// readers so every scalar gets the same R1/F-1 non-finite-is-absent rule
    /// every other provider in this assembly applies. Breaking Ground's
    /// deployed stations are mapped by <see cref="BreakingGroundViewProvider"/>
    /// alongside the DLC-gated bundled uplink.
    ///
    /// <para><b>Raw snapshot encoding (Gonogo.KSP.KspHost.BuildScience must
    /// populate exactly this shape at <c>Values["science"]</c>: entirely
    /// omitted, no key at all, whenever there's no active vessel):</b></para>
    /// <code>
    /// snapshot.Values["science"] = Dictionary&lt;string, object?&gt; {
    ///   "experiments": [ { "partName", "location" ("experiment"|"container"),
    ///     "experimentId", "subjectId", "title", "dataAmount",
    ///     "scienceValueRatio", "baseTransmitValue", "transmitBonus",
    ///     "labValue", "deployed", "inoperable", "situation" }, ... ] | null
    ///   "instruments": [ { "partId", "partName", "experimentId", "title",
    ///     "deployed", "inoperable", "rerunnable", "resettable",
    ///     "dataIsCollectable", "holdsData" }, ... ] | null
    ///   "lab": [ { "partName", "dataStored", "dataStorage", "storedScience",
    ///     "processingData", "statusText", "scientistCount", "scienceRate",
    ///     "isOperational" }, ... ] | null
    ///   "deployed": [ ... ] | null   // read by BreakingGroundViewProvider
    /// }
    /// </code>
    /// Separate channels (one per sub-group) rather than one combined
    /// topic: see <c>Gonogo.KSP.ScienceCoreUplink</c>'s doc comment for why.
    ///
    /// <para>These builders are no longer wired into the channel sources
    /// directly: they are the body of <see cref="Science.StockScienceBackend"/>,
    /// the Vanilla factory of the elected <c>"science"</c> capability (see
    /// <see cref="Science.ScienceElection"/>). Nothing about the mapping changed,
    /// the election is indirection only.</para>
    ///
    /// <para><b><c>science.archive</c> is the one exception to the elected
    /// vessel-science builders above.</b> It reads a sibling top-level key,
    /// <c>Values["scienceArchive"]</c>: a flat list of one entry per subject
    /// in the whole-career R&amp;D archive, populated by
    /// <c>Gonogo.KSP.KspHost.BuildScienceArchive</c>. It has to live outside
    /// the vessel-gated <c>"science"</c> group because that group is entirely
    /// omitted with no active vessel, and the archive is career-wide ground
    /// truth that must stream at the Space Center with nothing flying. Being
    /// stock R&amp;D bookkeeping it is provider-agnostic, wired straight to
    /// <see cref="BuildArchive"/> rather than through the elected backend.</para>
    /// </summary>
    public static class ScienceViewProvider
    {
        public const string ExperimentsTopic = "science.experiments";
        public const string InstrumentsTopic = "science.instruments";
        public const string LabTopic = "science.lab";
        public const string SensorsTopic = "science.sensors";
        public const string ExperimentBreakdownTopic = "science.experimentBreakdown";
        public const string ArchiveTopic = "science.archive";
        public const string TransmissionsTopic = "science.transmissions";

        public static List<ExperimentEntry>? BuildExperiments(KspSnapshot? snapshot) =>
            BuildList(snapshot, "experiments", BuildExperimentEntry);

        public static List<InstrumentEntry>? BuildInstruments(KspSnapshot? snapshot) =>
            BuildList(snapshot, "instruments", BuildInstrumentEntry);

        public static List<LabEntry>? BuildLab(KspSnapshot? snapshot) =>
            BuildList(snapshot, "lab", BuildLabEntry);

        public static List<SensorEntry>? BuildSensors(KspSnapshot? snapshot) =>
            BuildList(snapshot, "sensors", BuildSensorEntry);

        public static List<ExperimentBreakdownEntry>? BuildExperimentBreakdown(KspSnapshot? snapshot) =>
            BuildList(snapshot, "experimentBreakdown", BuildExperimentBreakdownEntry);

        /// <summary>
        /// Reads the whole-career R&D archive off a TOP-LEVEL
        /// <c>Values["scienceArchive"]</c> key, deliberately not nested
        /// under <c>Values["science"]</c> like every other builder in this
        /// class. The raw <c>"science"</c> group is only populated when
        /// there's an active vessel (see <c>KspHost.BuildScience</c>'s own
        /// guard), but the archive is career-wide ground truth that must
        /// stream at the Space Center with nothing flying, so it can't hang
        /// off the same vessel-gated key. Returns <c>null</c>, never an
        /// empty list, whenever the snapshot has no <c>"scienceArchive"</c>
        /// key at all (no R&amp;D instance to walk, e.g. Sandbox mode).
        /// </summary>
        public static object? BuildArchive(KspSnapshot? snapshot)
        {
            if (snapshot?.Values == null)
            {
                return null;
            }

            if (!snapshot.Values.TryGetValue("scienceArchive", out var rawList) || rawList is not IEnumerable<object?> list)
            {
                return null;
            }

            var result = new List<object?>();
            foreach (var rawEntry in list)
            {
                if (rawEntry is IDictionary<string, object?> entry)
                {
                    result.Add(BuildArchiveEntry(entry));
                }
            }
            return result;
        }

        /// <summary>
        /// Shared "pull a list out of Values['science'][key]" walk. Returns
        /// <c>null</c> whenever the snapshot has no <c>"science"</c> key at
        /// all, or the sub-group key is itself absent (KspHost's own
        /// <c>TryBuildGroup</c> can omit an individual sub-group on a build
        /// failure without taking out the others; see its own doc comment).
        /// A sub-group present with a null value is the vessel carrying none
        /// of it, which is a fact: it maps to an empty list.
        /// </summary>
        private static List<Entry>? BuildList<Entry>(KspSnapshot? snapshot, string key, Func<IDictionary<string, object?>, Entry> mapEntry)
        {
            if (snapshot?.Values == null)
            {
                return null;
            }

            if (!snapshot.Values.TryGetValue("science", out var raw) || raw is not IDictionary<string, object?> science)
            {
                return null;
            }

            if (!science.TryGetValue(key, out var rawList))
            {
                return null;
            }

            if (rawList == null)
            {
                return new List<Entry>();
            }

            if (rawList is not IEnumerable<object?> list)
            {
                return null;
            }

            var result = new List<Entry>();
            foreach (var rawEntry in list)
            {
                if (rawEntry is IDictionary<string, object?> entry)
                {
                    result.Add(mapEntry(entry));
                }
            }
            return result;
        }

        private static ExperimentEntry BuildExperimentEntry(IDictionary<string, object?> raw) => new ExperimentEntry
        {
            PartName = SnapshotDict.GetString(raw, "partName"),
            Location = SnapshotDict.GetString(raw, "location"),
            ExperimentId = SnapshotDict.GetString(raw, "experimentId"),
            SubjectId = SnapshotDict.GetString(raw, "subjectId"),
            Title = SnapshotDict.GetString(raw, "title"),
            DataAmount = SnapshotDict.GetDouble(raw, "dataAmount"),
            ScienceValueRatio = SnapshotDict.GetDouble(raw, "scienceValueRatio"),
            BaseTransmitValue = SnapshotDict.GetDouble(raw, "baseTransmitValue"),
            TransmitBonus = SnapshotDict.GetDouble(raw, "transmitBonus"),
            LabValue = SnapshotDict.GetDouble(raw, "labValue"),
            Deployed = SnapshotDict.GetBool(raw, "deployed"),
            Inoperable = SnapshotDict.GetBool(raw, "inoperable"),
            Situation = SnapshotDict.GetString(raw, "situation"),
            // Always emitted, never inferred from absence: see
            // ScienceValueModels. Stock's numbers above are R&D-curve values in
            // mits, and a consumer comparing them with another provider's needs
            // to be told so on every frame, not only on the other provider's.
            ValueModel = ScienceValueModels.Stock,
        };

        private static InstrumentEntry BuildInstrumentEntry(IDictionary<string, object?> raw) => new InstrumentEntry
        {
            PartId = SnapshotDict.GetString(raw, "partId"),
            PartName = SnapshotDict.GetString(raw, "partName"),
            ExperimentId = SnapshotDict.GetString(raw, "experimentId"),
            Title = SnapshotDict.GetString(raw, "title"),
            Deployed = SnapshotDict.GetBool(raw, "deployed"),
            Inoperable = SnapshotDict.GetBool(raw, "inoperable"),
            Rerunnable = SnapshotDict.GetBool(raw, "rerunnable"),
            Resettable = SnapshotDict.GetBool(raw, "resettable"),
            DataIsCollectable = SnapshotDict.GetBool(raw, "dataIsCollectable"),
            HoldsData = SnapshotDict.GetBool(raw, "holdsData"),
            Continuous = SnapshotDict.GetBool(raw, "continuous"),
            Running = SnapshotDict.GetBool(raw, "running"),
            Producing = SnapshotDict.GetBool(raw, "producing"),
            RunIssue = SnapshotDict.GetString(raw, "runIssue"),
            SubjectId = SnapshotDict.GetString(raw, "subjectId"),
            Science = SnapshotDict.GetDouble(raw, "science"),
            ScienceCap = SnapshotDict.GetDouble(raw, "scienceCap"),
        };

        private static LabEntry BuildLabEntry(IDictionary<string, object?> raw) => new LabEntry
        {
            PartId = SnapshotDict.GetString(raw, "partId"),
            PartName = SnapshotDict.GetString(raw, "partName"),
            DataStored = SnapshotDict.GetDouble(raw, "dataStored"),
            DataStorage = SnapshotDict.GetDouble(raw, "dataStorage"),
            StoredScience = SnapshotDict.GetDouble(raw, "storedScience"),
            ProcessingData = SnapshotDict.GetBool(raw, "processingData"),
            StatusText = SnapshotDict.GetString(raw, "statusText"),
            ScientistCount = SnapshotDict.GetInt(raw, "scientistCount"),
            ScienceRate = SnapshotDict.GetDouble(raw, "scienceRate"),
            ScienceRatePerMit = SnapshotDict.GetDouble(raw, "scienceRatePerMit"),
            ScienceYield = SnapshotDict.GetDouble(raw, "scienceYield"),
            ScienceCap = SnapshotDict.GetDouble(raw, "scienceCap"),
            IsOperational = SnapshotDict.GetBool(raw, "isOperational"),
            Running = SnapshotDict.GetBool(raw, "running"),
            Producing = SnapshotDict.GetBool(raw, "producing"),
            RunIssue = SnapshotDict.GetString(raw, "runIssue"),
            // Stock's lab is terminal: it produces science per game-day. See
            // ScienceValueModels and LabEntry.ValueModel.
            ValueModel = ScienceValueModels.Stock,
        };

        private static SensorEntry BuildSensorEntry(IDictionary<string, object?> raw) => new SensorEntry
        {
            PartId = SnapshotDict.GetString(raw, "partId"),
            PartName = SnapshotDict.GetString(raw, "partName"),
            Type = SnapshotDict.GetString(raw, "type"),
            Readout = SnapshotDict.GetString(raw, "readout"),
            Active = SnapshotDict.GetBool(raw, "active"),
        };

        private static ExperimentBreakdownEntry BuildExperimentBreakdownEntry(IDictionary<string, object?> raw) => new ExperimentBreakdownEntry
        {
            SubjectId = SnapshotDict.GetString(raw, "subjectId"),
            Biome = SnapshotDict.GetString(raw, "biome"),
            Situation = SnapshotDict.GetString(raw, "situation"),
            ExpTitle = SnapshotDict.GetString(raw, "expTitle"),
            DataMits = SnapshotDict.GetDouble(raw, "dataMits"),
            RemainingPotential = SnapshotDict.GetDouble(raw, "remainingPotential"),
            // Stock's rollup is the R&D snapshot, in mits. See
            // ScienceValueModels and ExperimentBreakdownEntry.ValueModel.
            ValueModel = ScienceValueModels.Stock,
        };

        // "remainingPotential" is read straight off the raw entry rather
        // than computed here as scienceCap - science: KspHost.BuildScienceArchive
        // is the one place that does the subtraction (same idiom as
        // BuildExperimentBreakdownEntry above), so this layer stays a pure
        // pass-through with the usual non-finite-is-absent rule.
        private static Dictionary<string, object?> BuildArchiveEntry(IDictionary<string, object?> raw) => new Dictionary<string, object?>
        {
            ["subjectId"] = SnapshotDict.GetString(raw, "subjectId"),
            ["experimentId"] = SnapshotDict.GetString(raw, "experimentId"),
            ["experimentTitle"] = SnapshotDict.GetString(raw, "experimentTitle"),
            ["body"] = SnapshotDict.GetString(raw, "body"),
            ["situation"] = SnapshotDict.GetString(raw, "situation"),
            ["biome"] = SnapshotDict.GetString(raw, "biome"),
            ["title"] = SnapshotDict.GetString(raw, "title"),
            ["science"] = SnapshotDict.GetDouble(raw, "science"),
            ["scienceCap"] = SnapshotDict.GetDouble(raw, "scienceCap"),
            ["remainingPotential"] = SnapshotDict.GetDouble(raw, "remainingPotential"),
            ["subjectValue"] = SnapshotDict.GetDouble(raw, "subjectValue"),
        };
    }
}
