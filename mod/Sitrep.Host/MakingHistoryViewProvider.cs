using System.Collections.Generic;
using Sitrep.Contract;

namespace Sitrep.Host
{
    /// <summary>
    /// KSP-free mapping logic for the Making History uplink's
    /// <c>missions.active</c> channel. The capture
    /// (<c>Gonogo.KSP.MissionCapture.Build</c>) records raw facts about the
    /// running mission; this derives the contract's
    /// <see cref="MissionObjectiveState"/> from them, so the one rule an
    /// operator reads is testable without a game.
    ///
    /// <code>
    /// snapshot.Values["missions"] = { "name", "phase", "started" (bool?), "finished" (bool?),
    ///     "succeeded" (bool?), "scoreEnabled" (bool?), "score" (double?), "maxScore" (double?),
    ///     "objectives": [ { "id", "title", "description", "hasBeenActivated" (bool?), "isActive" (bool?),
    ///         "test": { "kind", "altitude", "operator", "radar", "situation", "body", "ignoreSurfaceVelocity", "surfaceVelocity" } }, ... ] }
    /// </code>
    ///
    /// The group is absent when there is no mission to report, which maps to a
    /// <c>null</c> payload.
    /// </summary>
    public static class MakingHistoryViewProvider
    {
        public const string MissionTopic = "missions.active";

        public static object? BuildMissionStatus(KspSnapshot? snapshot)
        {
            if (snapshot?.Values == null)
            {
                return null;
            }

            if (!snapshot.Values.TryGetValue("missions", out var raw) || raw is not IDictionary<string, object?> mission)
            {
                return null;
            }

            var finished = SnapshotDict.GetBool(mission, "finished");
            var succeeded = SnapshotDict.GetBool(mission, "succeeded");

            var objectives = new List<object?>();
            if (mission.TryGetValue("objectives", out var rawList) && rawList is IEnumerable<object?> list)
            {
                foreach (var rawEntry in list)
                {
                    if (rawEntry is IDictionary<string, object?> entry)
                    {
                        objectives.Add(BuildMissionObjectiveEntry(entry, finished, succeeded));
                    }
                }
            }

            return new Dictionary<string, object?>
            {
                ["name"] = SnapshotDict.GetString(mission, "name"),
                ["phase"] = SnapshotDict.GetString(mission, "phase"),
                ["started"] = SnapshotDict.GetBool(mission, "started"),
                ["finished"] = finished,
                ["succeeded"] = succeeded,
                ["scoreEnabled"] = SnapshotDict.GetBool(mission, "scoreEnabled"),
                ["score"] = SnapshotDict.GetDouble(mission, "score"),
                ["maxScore"] = SnapshotDict.GetDouble(mission, "maxScore"),
                ["objectives"] = objectives,
            };
        }

        private static Dictionary<string, object?> BuildMissionObjectiveEntry(IDictionary<string, object?> raw, bool? missionFinished, bool? missionSucceeded) => new Dictionary<string, object?>
        {
            ["id"] = SnapshotDict.GetString(raw, "id"),
            ["title"] = SnapshotDict.GetString(raw, "title"),
            ["description"] = SnapshotDict.GetString(raw, "description"),
            ["state"] = (int?)ObjectiveState(
                SnapshotDict.GetBool(raw, "hasBeenActivated"),
                SnapshotDict.GetBool(raw, "isActive"),
                missionFinished,
                missionSucceeded),
            ["test"] = BuildMissionObjectiveTest(raw),
        };

        /// <summary>
        /// The objective's test, or <c>null</c> when the capture found none. Every
        /// field the capture did not read stays <c>null</c>: absence is never a zero.
        /// </summary>
        private static Dictionary<string, object?>? BuildMissionObjectiveTest(IDictionary<string, object?> raw)
        {
            if (!raw.TryGetValue("test", out var rawTest) || rawTest is not IDictionary<string, object?> test)
            {
                return null;
            }

            var kind = SnapshotDict.GetString(test, "kind");
            if (string.IsNullOrEmpty(kind))
            {
                return null;
            }

            return new Dictionary<string, object?>
            {
                ["kind"] = kind,
                ["fields"] = BuildMissionTestFields(test),
            };
        }

        /// <summary>The values the objective's test carries, each <c>null</c> for a kind that has none of it.</summary>
        private static Dictionary<string, object?> BuildMissionTestFields(IDictionary<string, object?> test) => new Dictionary<string, object?>
        {
            ["altitude"] = SnapshotDict.GetDouble(test, "altitude"),
            ["operator"] = SnapshotDict.GetString(test, "operator"),
            ["radar"] = SnapshotDict.GetBool(test, "radar"),
            ["situation"] = SnapshotDict.GetString(test, "situation"),
            ["body"] = SnapshotDict.GetString(test, "body"),
            ["ignoreSurfaceVelocity"] = SnapshotDict.GetBool(test, "ignoreSurfaceVelocity"),
            ["surfaceVelocity"] = SnapshotDict.GetDouble(test, "surfaceVelocity"),
        };

        /// <summary>
        /// The state of one objective node: <c>null</c> when whether the mission
        /// reached it could not be read, since a guess would tell the operator
        /// something about a mission the capture never saw.
        ///
        /// <para>A node the mission never reached is Pending, or Failed once the
        /// mission has ended without success. A reached node that is still the
        /// active node is Active while the mission runs (the game makes a node
        /// active when its test passes, so Active means met, not being attempted), and on a finished
        /// mission is Reached when it succeeded and Failed when it did not. A
        /// reached node the mission has moved past is Reached.</para>
        /// </summary>
        public static MissionObjectiveState? ObjectiveState(bool? hasBeenActivated, bool? isActive, bool? missionFinished, bool? missionSucceeded)
        {
            if (hasBeenActivated == null)
            {
                return null;
            }

            var ended = missionFinished == true;
            var failedEnd = ended && missionSucceeded != true;

            if (hasBeenActivated == false)
            {
                return failedEnd ? MissionObjectiveState.Failed : MissionObjectiveState.Pending;
            }

            if (isActive == true)
            {
                if (!ended)
                {
                    return MissionObjectiveState.Active;
                }

                return failedEnd ? MissionObjectiveState.Failed : MissionObjectiveState.Reached;
            }

            return MissionObjectiveState.Reached;
        }
    }
}
