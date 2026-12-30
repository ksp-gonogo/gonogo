using System;
using System.Collections.Generic;
using System.Globalization;
using UnityEngine;

namespace Gonogo.KSP
{
    /// <summary>The craft open in KSP's vehicle editor, read on the main thread.</summary>
    internal sealed class EditorFloor : IEditorFloor
    {
        private readonly Func<string> _aerodynamics;
        private readonly Func<Sitrep.Contract.IActionGroupsBackend?> _actionGroups;

        public EditorFloor(Func<string> aerodynamics, Func<Sitrep.Contract.IActionGroupsBackend?> actionGroups)
        {
            _aerodynamics = aerodynamics;
            _actionGroups = actionGroups;
        }

        private ShipConstruct? _lastShip;
        private uint _lastRoot;
        private bool _replaced;

        /* While the other hangar's scene is still unloading, the editor object holds the craft of the facility just left, which is not this editor's craft. */
        public bool IsOpen =>
            HighLogic.LoadedSceneIsEditor
            && EditorLogic.fetch != null
            && EditorLogic.fetch.ship != null
            && !FromOtherFacility(EditorLogic.fetch.ship);

        public int Session => EditorLogic.fetch == null ? 0 : unchecked((EditorLogic.fetch.GetInstanceID() * 31) + (int)EditorDriver.editorFacility);

        private static bool FromOtherFacility(ShipConstruct ship) =>
            (ship.shipFacility == EditorFacility.VAB || ship.shipFacility == EditorFacility.SPH)
            && ship.shipFacility != EditorDriver.editorFacility;

        public double Clock => Time.realtimeSinceStartup;

        public bool PartHeld => EditorLogic.SelectedPart != null;

        public bool DvReady
        {
            get
            {
                var dv = EditorLogic.fetch.ship.vesselDeltaV;
                return dv != null && dv.IsReady && !dv.SimulationRunning;
            }
        }

        public string ShipName => EditorLogic.fetch.ship.shipName ?? "";

        /* Asked on every tick, so it builds nothing. */
        public ulong Unannounced
        {
            get
            {
                var key = new FlightModelKey();
                foreach (var part in EditorLogic.fetch.ship.parts)
                {
                    if (part != null)
                    {
                        EditorPhysicsRead.AddShielding(ref key, part);
                        AddEngineModes(ref key, part);
                    }
                }

                return key.Value;
            }
        }

        private static void AddEngineModes(ref FlightModelKey key, Part part)
        {
            for (var i = 0; i < part.Modules.Count; i++)
            {
                if (part.Modules[i] is MultiModeEngine modes)
                {
                    FlightModelSettings.AddModule(ref key, modes);
                }
            }
        }

        public string LaunchSite => EditorLogic.fetch.launchSiteName ?? "";

        public IDictionary<string, object?>? ReadLaunch() => EditorPhysicsRead.Launch(LaunchSite);

        public bool TakeCraftReplaced()
        {
            var ship = EditorLogic.fetch.ship;
            var root = ship.parts.Count > 0 && ship.parts[0] != null ? ship.parts[0].persistentId : 0u;
            if (!ReferenceEquals(ship, _lastShip) || root != _lastRoot)
            {
                _lastShip = ship;
                _lastRoot = root;
                _replaced = true;
            }

            var replaced = _replaced;
            _replaced = false;
            return replaced;
        }

        public EditorRead Read(int revision, bool dvReady)
        {
            var ship = EditorLogic.fetch.ship;
            var root = EditorLogic.RootPart != null ? EditorLogic.RootPart : (ship.parts.Count > 0 ? ship.parts[0] : null);
            /* The game brings every part's mass up to date as it adds the craft up, so the craft is weighed before its parts are read: the rows and the total are then the same masses. */
            var total = ship.GetShipMass(out var dry, out _);
            var partRows = root != null ? KspHost.BuildEditorTopology(ship, root) : new List<object?>();
            /* Weighing the craft rebuilds each part's mass without the kerbals assigned to it, so they are added back to the rows, the totals and the centre of mass. */
            var crew = CrewMasses(ship);
            var crewTotal = 0f;
            var crewById = new Dictionary<string, double>(StringComparer.Ordinal);
            foreach (var entry in crew)
            {
                crewTotal += entry.Value;
                crewById[entry.Key.persistentId.ToString(CultureInfo.InvariantCulture)] = entry.Value;
            }
            var appValues = DeltaVGlobals.DeltaVAppValues;
            var craft = new Dictionary<string, object?>
            {
                ["revision"] = revision,
                ["facility"] = (int)Facility(ship),
                ["name"] = ship.shipName ?? "",
                ["mass"] = (double)total,
                ["dryMass"] = (double)dry,
                ["centreOfMass"] = root != null && total + crewTotal > 0f ? CentreOfMass(ship, root, total + crewTotal, crew) : null,
                ["dvReady"] = dvReady,
                ["dvBody"] = appValues?.body != null ? appValues.body.bodyName : null,
                ["dvAltitude"] = appValues != null ? appValues.altitude : (double?)null,
                ["deltaV"] = dvReady && ship.vesselDeltaV != null ? StageFigureRows.Group(ship.vesselDeltaV) : null,
                ["customGroups"] = CustomGroups(),
            };

            EditorCrewMass.Add(craft, partRows, crewById);

            return new EditorRead
            {
                Craft = craft,
                Parts = new Dictionary<string, object?> { ["revision"] = revision, ["parts"] = partRows },
                Physics = root != null ? EditorPhysicsRead.Physics(ship, root, revision, _aerodynamics()) : new Dictionary<string, object?> { ["revision"] = revision },
            };
        }

        /* Asked of the elected backend, so a mod that adds groups lists them here with no edit. Stock has no vessel to read in a hangar and answers null. */
        private List<object?>? CustomGroups()
        {
            var groups = _actionGroups()?.Groups();
            if (groups == null)
            {
                return null;
            }

            var wire = new List<object?>(groups.Count);
            foreach (var group in groups)
            {
                wire.Add(new Dictionary<string, object?> { ["index"] = group.Index, ["name"] = group.Name });
            }

            return wire;
        }

        private static Sitrep.Contract.KspEditorFacility Facility(ShipConstruct ship) => ship.shipFacility switch
        {
            EditorFacility.VAB => Sitrep.Contract.KspEditorFacility.VAB,
            EditorFacility.SPH => Sitrep.Contract.KspEditorFacility.SPH,
            _ => Sitrep.Contract.KspEditorFacility.None,
        };

        /* What the kerbals assigned to each crewed part weigh, in tonnes, summed the way the game sums them into Part.mass. A kerbal in an external seat weighs as the whole EVA kerbal; each also brings their suit's resources and inventory. */
        private static Dictionary<Part, float> CrewMasses(ShipConstruct ship)
        {
            var masses = new Dictionary<Part, float>();
            var manifest = ShipConstruction.ShipManifest;
            if (manifest == null)
            {
                return masses;
            }

            foreach (var part in ship.parts)
            {
                var seats = part != null ? manifest.GetPartCrewManifest(part.craftID) : null;
                if (seats == null)
                {
                    continue;
                }

                var mass = 0f;
                foreach (var kerbal in seats.GetPartCrew())
                {
                    if (kerbal == null)
                    {
                        continue;
                    }

                    if (part!.Modules.Contains<KerbalSeat>())
                    {
                        var eva = PartLoader.getPartInfoByName(kerbal.GetKerbalEVAPartName())?.partPrefab.GetComponent<KerbalEVA>();
                        if (eva == null)
                        {
                            continue;
                        }

                        mass += eva.initialMass * eva.massMultiplier;
                    }
                    else
                    {
                        mass += PhysicsGlobals.KerbalCrewMass;
                    }

                    mass += kerbal.ResourceMass() + kerbal.InventoryMass();
                }

                if (mass > 0f)
                {
                    masses[part!] = mass;
                }
            }

            return masses;
        }

        /* Each part weighs at its own centre of mass, as the editor's own marker does. */
        private static double[] CentreOfMass(ShipConstruct ship, Part root, float total, Dictionary<Part, float> crew)
        {
            var sum = Vector3.zero;
            foreach (var part in ship.parts)
            {
                if (part == null)
                {
                    continue;
                }

                crew.TryGetValue(part, out var aboard);
                var mass = part.mass + part.GetResourceMass() + aboard;
                sum += mass * root.transform.InverseTransformPoint(part.transform.TransformPoint(part.CoMOffset));
            }

            var centre = sum / total;
            return new double[] { centre.x, centre.y, centre.z };
        }
    }
}
