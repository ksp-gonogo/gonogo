using System;
using System.Globalization;
using System.IO;
using System.Reflection;
using Sitrep.Contract;

namespace Sitrep.Host.Comms
{
    /// <summary>
    /// DEV-ONLY. While <c>PluginData/routehop-enable.cfg</c> exists beside this
    /// assembly, appends to <c>PluginData/routehop-plan.log</c> one line for each end
    /// of each live-route hop weighed with positions: the time the route was taken at,
    /// the node, where the route placed it in the plan's axes, where the contact plan
    /// places the same node at the same time, and the distance between the two. With
    /// no enable file nothing here does anything.
    /// </summary>
    internal static class PlacedRouteTrace
    {
        private static readonly object Gate = new object();
        private static string? _folder;
        private static bool _folderRead;
        private static DateTime _checked = DateTime.MinValue;
        private static bool _on;

        internal static void Hop(int hop, string from, string to, HopEnds ends, IContactPositions? positions, double ut)
        {
            if (!Enabled())
            {
                return;
            }

            Write(ut, hop, "from", from, ends.From, positions);
            Write(ut, hop, "to", to, ends.To, positions);
        }

        private static void Write(double ut, int hop, string end, string node, Vector3d? placed, IContactPositions? positions)
        {
            var inv = CultureInfo.InvariantCulture;
            var plan = positions?.NodeAt(node, ut);
            var apart = placed.HasValue && plan.HasValue ? (placed.Value - plan.Value).Magnitude().ToString("F1", inv) : "-";
            var line = ut.ToString("F2", inv) + "\t" + hop.ToString(inv) + "\t" + end + "\t" + node + "\tplaced=" + Text(placed) + "\tplan=" + Text(plan) + "\tapart_m=" + apart + "\n";
            try
            {
                lock (Gate)
                {
                    File.AppendAllText(Path.Combine(_folder!, "routehop-plan.log"), line);
                }
            }
            catch (Exception)
            {
                // A diagnostic that cannot write says nothing.
            }
        }

        private static string Text(Vector3d? v) =>
            v.HasValue ? v.Value.X.ToString("F1", CultureInfo.InvariantCulture) + "," + v.Value.Y.ToString("F1", CultureInfo.InvariantCulture) + "," + v.Value.Z.ToString("F1", CultureInfo.InvariantCulture) : "-";

        private static bool Enabled()
        {
            lock (Gate)
            {
                if (!_folderRead)
                {
                    _folderRead = true;
                    var dir = Path.GetDirectoryName(typeof(PlacedRouteTrace).Assembly.Location);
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
}
