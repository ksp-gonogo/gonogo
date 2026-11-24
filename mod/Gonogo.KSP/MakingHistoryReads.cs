using System;
using System.Collections.Generic;

namespace Gonogo.KSP
{
    /// <summary>
    /// The decisions in the Making History capture that need no live mission,
    /// carved out of <see cref="MissionCapture"/> so a headless test can reach
    /// them. Carries no KSP or Unity type, which is what lets the test project
    /// compile it unconditionally.
    /// </summary>
    public static class MakingHistoryReads
    {
        /// <summary>
        /// Which of the loaded missions to report, as an index into the list, or
        /// -1 when there is none.
        ///
        /// <para>A mission that is running wins. Failing that, one that has just
        /// ended, so the outcome stays visible until the game leaves the mission.
        /// Failing that, the first one loaded, which is a mission that has been
        /// set up but not started.</para>
        /// </summary>
        public static int PickMission(IReadOnlyList<(bool Started, bool Ended)> missions)
        {
            if (missions.Count == 0)
            {
                return -1;
            }

            for (var i = 0; i < missions.Count; i++)
            {
                if (missions[i].Started && !missions[i].Ended)
                {
                    return i;
                }
            }

            for (var i = 0; i < missions.Count; i++)
            {
                if (missions[i].Ended)
                {
                    return i;
                }
            }

            return 0;
        }

        /// <summary>
        /// The raw <c>test</c> group of one objective node: the test kind and the
        /// fields a Planning mapper reads, or <c>null</c> when the node does not
        /// carry exactly one test module, since a client that predicted half of an
        /// all-of or any-of test would claim more than the game checks.
        ///
        /// <para><paramref name="read"/> returns the named member of the module, or
        /// <c>null</c> when it has none or it could not be read. The members asked
        /// for are the game's own field names, plus <c>locationBody</c> and
        /// <c>orbitBody</c>, the body names the caller works out from the module's
        /// location and orbit. A field the kind does not carry is left out of the
        /// result, so it reaches the wire as absent and never as zero.</para>
        /// </summary>
        public static Dictionary<string, object?>? TestFields(int moduleCount, string? kind, Func<string, object?> read)
        {
            if (moduleCount != 1 || string.IsNullOrEmpty(kind))
            {
                return null;
            }

            var test = new Dictionary<string, object?> { ["kind"] = kind };
            switch (kind)
            {
                case "TestVesselAltitude":
                    test["altitude"] = AsDouble(read("altitude"));
                    test["operator"] = read("comparisonOperator")?.ToString() == "LessThan" ? "less" : "greater";
                    test["radar"] = read("useRadarAltimiter") as bool?;
                    break;
                case "TestVesselSituationLanded":
                case "TestVesselSituationSplashed":
                    test["situation"] = read("situation")?.ToString();
                    test["body"] = read("locationBody") as string;
                    test["ignoreSurfaceVelocity"] = read("ignoreSurfaceVelocity") as bool?;
                    test["surfaceVelocity"] = AsDouble(read("surfaceVelocity"));
                    break;
                case "TestOrbit":
                    test["body"] = read("orbitBody") as string;
                    break;
            }

            return test;
        }

        private static double? AsDouble(object? value)
        {
            if (value is double d && !double.IsNaN(d) && !double.IsInfinity(d))
            {
                return d;
            }

            return null;
        }
    }
}
