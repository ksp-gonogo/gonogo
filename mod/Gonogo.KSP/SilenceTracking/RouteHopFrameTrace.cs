using System;
using System.Globalization;
using System.IO;

namespace Gonogo.KSP.SilenceTracking
{
    /// <summary>
    /// DEV-ONLY. While <c>PluginData/routehop-enable.cfg</c> exists beside this
    /// assembly, appends to <c>PluginData/routehop-frame.log</c> one line for each
    /// node placed in the contact plan's axes: the game's own clock, whether the frame
    /// fitted and its heading in degrees, the position the route gave in the world axes,
    /// the node's <c>precisePosition</c>, whether a home node was placed from its
    /// coordinates, and the position in the plan's axes. With no enable file nothing
    /// here does anything.
    /// </summary>
    internal static class RouteHopFrameTrace
    {
        private static readonly object Gate = new object();
        private static string? _folder;
        private static bool _folderRead;
        private static DateTime _checked = DateTime.MinValue;
        private static bool _on;

        internal static bool Enabled
        {
            get
            {
                lock (Gate)
                {
                    if (!_folderRead)
                    {
                        _folderRead = true;
                        var dir = Path.GetDirectoryName(typeof(RouteHopFrameTrace).Assembly.Location);
                        _folder = string.IsNullOrEmpty(dir) ? null : Path.Combine(dir, "PluginData");
                    }

                    if (_folder == null)
                    {
                        return false;
                    }

                    if ((DateTime.UtcNow - _checked).TotalSeconds >= 1.0)
                    {
                        _checked = DateTime.UtcNow;
                        _on = File.Exists(Path.Combine(_folder, "routehop-enable.cfg"));
                    }

                    return _on;
                }
            }
        }

        internal static void Record(
            string nodeId, bool fitted, double yawRadians, Sitrep.Contract.Vector3d? given, CommNet.CommNode node, bool fromCoordinates, Sitrep.Contract.Vector3d? placed, Vector3d? used = null, double? orbitGap = null)
        {
            if (!Enabled)
            {
                return;
            }

            var precise = node.precisePosition;
            var inv = CultureInfo.InvariantCulture;
            string Text(double x, double y, double z) =>
                x.ToString("F1", inv) + "," + y.ToString("F1", inv) + "," + z.ToString("F1", inv);
            var line = Planetarium.GetUniversalTime().ToString("F2", inv)
                + "\t" + nodeId
                + "\tfit=" + (fitted ? "ok" : "failed")
                + "\tyaw_deg=" + (yawRadians * 180.0 / Math.PI).ToString("F3", inv)
                + "\tgiven=" + (given.HasValue ? Text(given.Value.X, given.Value.Y, given.Value.Z) : "-")
                + "\tprecise=" + Text(precise.x, precise.y, precise.z)
                + "\tused=" + (used.HasValue ? Text(used.Value.x, used.Value.y, used.Value.z) : "-")
                + "\torbit_gap_m=" + (orbitGap.HasValue ? orbitGap.Value.ToString("F2", inv) : "-")
                + "\thome_from_coordinates=" + (fromCoordinates ? "yes" : "no")
                + "\tplaced=" + (placed.HasValue ? Text(placed.Value.X, placed.Value.Y, placed.Value.Z) : "-")
                + "\n";
            try
            {
                lock (Gate)
                {
                    File.AppendAllText(Path.Combine(_folder!, "routehop-frame.log"), line);
                }
            }
            catch (Exception)
            {
                // A diagnostic that cannot write says nothing.
            }
        }
    }
}
