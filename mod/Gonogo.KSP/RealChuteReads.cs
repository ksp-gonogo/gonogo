using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.Reflection;
using Sitrep.Host;

namespace Gonogo.KSP
{
    /// <summary>
    /// RealChute's canopies read off its part module by member name, since the
    /// mod is not a reference of this one and is absent on most installs. Its
    /// module is no <c>ModuleParachute</c>, and it pushes on the craft directly,
    /// so neither the stock parachute reads nor the parts' own drag hold it.
    /// </summary>
    public static class RealChuteReads
    {
        /// <summary>
        /// Every canopy the module carries, or null when it is not a RealChute
        /// module. A module whose canopies cannot be reached gives one canopy with
        /// nothing known about it, so a craft that has one is never read as having none.
        /// </summary>
        /// <param name="module">The part module.</param>
        /// <param name="onFailure">Told the name of each member that could not be read.</param>
        public static IReadOnlyList<AreaCanopy>? Read(object? module, Action<string>? onFailure = null)
        {
            if (module?.GetType().Name != "RealChuteModule")
            {
                return null;
            }
            var canopies = new List<AreaCanopy>();
            if (!(Member(module, "parachutes", onFailure) is IEnumerable parachutes))
            {
                canopies.Add(new AreaCanopy());
                return canopies;
            }
            var waiting = Waiting(Flag(module, "armed", onFailure), Flag(module, "staged", onFailure));
            foreach (var parachute in parachutes)
            {
                if (parachute != null)
                {
                    canopies.Add(Canopy(parachute, waiting, onFailure));
                }
            }
            return canopies;
        }

        /// <summary>
        /// How each canopy the module carries is set up to open, keyed as
        /// <c>EditorCanopy</c> is, or null when it is not a RealChute module. A
        /// canopy with any figure that could not be read is listed with none, so
        /// that no figure standing null for "never" can be one that was not read.
        /// </summary>
        /// <param name="module">The part module.</param>
        /// <param name="onFailure">Told the name of each member that could not be read.</param>
        public static List<object?>? Design(object? module, Action<string>? onFailure = null)
        {
            if (module?.GetType().Name != "RealChuteModule")
            {
                return null;
            }
            var canopies = new List<object?>();
            var delay = Number(module, "timer", onFailure);
            var descendingOnly = Flag(module, "mustGoDown", onFailure);
            if (Member(module, "parachutes", onFailure) is IEnumerable parachutes)
            {
                foreach (var parachute in parachutes)
                {
                    canopies.Add(parachute == null ? Unread() : Design(parachute, delay, descendingOnly, onFailure));
                }
            }
            if (canopies.Count == 0)
            {
                canopies.Add(Unread());
            }
            return canopies;
        }

        private static Dictionary<string, object?> Design(object parachute, double? delay, bool? descendingOnly, Action<string>? onFailure)
        {
            var material = Member(parachute, "mat", onFailure);
            var byPressure = Flag(parachute, "minIsPressure", onFailure);
            var opensAt = byPressure == null ? null : Number(parachute, byPressure.Value ? "minPressure" : "minDeployment", onFailure);
            var cutsBelow = Number(parachute, "cutAlt", onFailure);
            var canopy = new Dictionary<string, object?>
            {
                ["dragCoefficient"] = material == null ? null : Number(material, "DragCoefficient", onFailure),
                ["partOpenArea"] = AreaOf(Number(parachute, "preDeployedDiameter", onFailure)),
                ["openArea"] = AreaOf(Number(parachute, "deployedDiameter", onFailure)),
                ["partOpenSeconds"] = Number(parachute, "preDeploymentSpeed", onFailure),
                ["openSeconds"] = Number(parachute, "deploymentSpeed", onFailure),
                ["deployAltitude"] = Number(parachute, "deploymentAlt", onFailure),
                ["delaySeconds"] = delay,
                ["descendingOnly"] = descendingOnly,
            };
            if (canopy.ContainsValue(null) || opensAt == null || cutsBelow == null)
            {
                return Unread();
            }
            canopy["minAirPressureToOpen"] = byPressure == true ? opensAt : null;
            canopy["opensBelow"] = byPressure == false ? opensAt : null;
            canopy["cutAltitude"] = cutsBelow > 0.0 ? cutsBelow : null;
            return canopy;
        }

        private static Dictionary<string, object?> Unread() => new Dictionary<string, object?>
        {
            ["dragCoefficient"] = null,
            ["partOpenArea"] = null,
            ["openArea"] = null,
            ["partOpenSeconds"] = null,
            ["openSeconds"] = null,
            ["minAirPressureToOpen"] = null,
            ["opensBelow"] = null,
            ["deployAltitude"] = null,
            ["cutAltitude"] = null,
            ["delaySeconds"] = null,
            ["descendingOnly"] = null,
        };

        /// <summary>The module drops <c>armed</c> as soon as any of its canopies may open, and stays <c>staged</c> while the others wait.</summary>
        private static bool? Waiting(bool? armed, bool? staged)
        {
            if (armed == true || staged == true)
            {
                return true;
            }
            return armed == null || staged == null ? null : false;
        }

        private static AreaCanopy Canopy(object parachute, bool? waiting, Action<string>? onFailure)
        {
            var partSeconds = Number(parachute, "preDeploymentSpeed", onFailure);
            var time = Number(parachute, "time", onFailure);
            var cutsBelow = Number(parachute, "cutAlt", onFailure);
            var byPressure = Flag(parachute, "minIsPressure", onFailure);
            var material = Member(parachute, "mat", onFailure);
            return new AreaCanopy
            {
                State = Member(parachute, "depState", onFailure) as string,
                Armed = waiting,
                DragCoefficient = material == null ? null : Number(material, "DragCoefficient", onFailure),
                PartOpenArea = AreaOf(Number(parachute, "preDeployedDiameter", onFailure)),
                FullyOpenArea = AreaOf(Number(parachute, "deployedDiameter", onFailure)),
                AreaNow = Number(parachute, "currentArea", onFailure),
                PartOpenSeconds = partSeconds,
                FullyOpenSeconds = Number(parachute, "deploymentSpeed", onFailure),
                // The timer starts again once the streamer has finished opening, which "played" records.
                SecondsIntoStage = Flag(parachute, "played", null) == false && !IsStreamer(parachute) ? time - partSeconds : time,
                FullyOpensBelow = Number(parachute, "deploymentAlt", onFailure),
                CutsBelow = cutsBelow > 0.0 ? cutsBelow : null,
                OpensAtPressure = byPressure == true ? Number(parachute, "minPressure", onFailure) : null,
                OpensBelow = byPressure == false ? Number(parachute, "minDeployment", onFailure) : null,
            };
        }

        private static bool IsStreamer(object parachute) => Member(parachute, "depState", null) as string == "PREDEPLOYED";

        private static double? AreaOf(double? diameter) => Math.PI * diameter * diameter / 4.0;

        private static bool? Flag(object instance, string name, Action<string>? onFailure) => Member(instance, name, onFailure) as bool?;

        private static double? Number(object instance, string name, Action<string>? onFailure)
        {
            var value = Member(instance, name, onFailure);
            if (!(value is float || value is double || value is int))
            {
                return null;
            }
            var number = Convert.ToDouble(value, CultureInfo.InvariantCulture);
            return double.IsNaN(number) || double.IsInfinity(number) ? null : number;
        }

        /// <summary>A field or property of any visibility: RealChute keeps a canopy's material internal.</summary>
        private static object? Member(object instance, string name, Action<string>? onFailure)
        {
            const BindingFlags any = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance;
            var type = instance.GetType();
            try
            {
                var field = type.GetField(name, any);
                if (field != null)
                {
                    return field.GetValue(instance);
                }
                var property = type.GetProperty(name, any);
                if (property != null)
                {
                    return property.GetValue(instance, null);
                }
            }
            catch (Exception ex)
            {
                onFailure?.Invoke(type.Name + "." + name + ": " + (ex.InnerException ?? ex).Message);
                return null;
            }
            onFailure?.Invoke(type.Name + "." + name + ": no such member");
            return null;
        }
    }
}
