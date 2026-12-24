using System;
using Sitrep.Contract;

namespace Sitrep.Host.Science
{
    /// <summary>The <c>science.*</c> Topics read off a craft, each mapped by whichever science backend is elected.</summary>
    public static class ScienceSources
    {
        /// <summary>
        /// Registers the source of each science Topic that describes a craft, kept for every
        /// craft, asking <paramref name="backend"/> on every read. Only stock's backend reads
        /// the snapshot it is given: another answers for the flown craft alone, so it is not
        /// asked about any other.
        /// </summary>
        public static void Register(IUplinkHost host, Func<IScienceBackend> backend)
        {
            var hold = LabValueHold();
            hold.AttachTo(host);
            Follow(host, backend, ScienceViewProvider.ExperimentsTopic, "experiments", (b, s) => b.Experiments(hold.Fill(s)));
            Follow(host, backend, ScienceViewProvider.InstrumentsTopic, "instruments", (b, s) => b.Instruments(s));
            Follow(host, backend, ScienceViewProvider.LabTopic, "lab", (b, s) => b.Lab(s));
            Follow(host, backend, ScienceViewProvider.SensorsTopic, "sensors", (b, s) => b.Sensors(s));
            Follow(host, backend, ScienceViewProvider.ExperimentBreakdownTopic, "experimentBreakdown", (b, s) => b.ExperimentBreakdown(s));
        }

        /// <summary>Keeps what a laboratory would make of a stored result, for the same result in the same place, while the craft is on rails.</summary>
        internal static LoadedRowsHold LabValueHold() => new LoadedRowsHold(
            "science", "experiments",
            sameRow: new[] { "partId", "location", "subjectId" },
            held: new[] { "labValue" });

        /// <summary>Whether <paramref name="backend"/> can read a craft that is not the flown one.</summary>
        public static bool ReadsAnyCraft(IScienceBackend? backend) => backend is StockScienceBackend;

        private static void Follow(IUplinkHost host, Func<IScienceBackend> backend, string topic, string key, Func<IScienceBackend, KspSnapshot?, object?> map) =>
            CraftLaneSnapshot.AddFollowing(host, topic, "science", key, snapshot =>
            {
                var elected = backend();
                return CraftLaneSnapshot.IsOfAnotherCraft(snapshot) && !ReadsAnyCraft(elected) ? null : map(elected, snapshot);
            });
    }
}
