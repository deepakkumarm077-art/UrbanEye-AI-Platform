import { Complaint, IssueCategory, MunicipalDepartment } from '../types';

export const CATEGORY_METADATA: Record<
  IssueCategory,
  { label: string; department: string; canonicalDepartment: MunicipalDepartment; icon: string }
> = {
  pothole_roads: {
    label: 'Potholes & Damaged Roads',
    department: 'Roads and Engineering',
    canonicalDepartment: 'Roads and Engineering',
    icon: 'Hammer',
  },
  garbage_sanitation: {
    label: 'Overflowing Garbage & Sanitation',
    department: 'Sanitation and Solid Waste Management',
    canonicalDepartment: 'Sanitation and Solid Waste Management',
    icon: 'Trash2',
  },
  broken_streetlights: {
    label: 'Broken Streetlights & Electrical',
    department: 'Streetlights and Electrical',
    canonicalDepartment: 'Streetlights and Electrical',
    icon: 'Lightbulb',
  },
  water_leakage: {
    label: 'Water Pipeline Leakage',
    department: 'Water Supply',
    canonicalDepartment: 'Water Supply',
    icon: 'Droplets',
  },
  blocked_drainage: {
    label: 'Blocked Drainage & Manholes',
    department: 'Drainage and Sewerage',
    canonicalDepartment: 'Drainage and Sewerage',
    icon: 'Waves',
  },
  other: {
    label: 'Other Civic Infrastructure',
    department: 'Other Civic Services',
    canonicalDepartment: 'Other Civic Services',
    icon: 'AlertCircle',
  },
};

export const HYDERABAD_ZONES = [
  'Serilingampally (Hitec City / Gachibowli / Madhapur)',
  'Khairatabad (Banjara Hills / Jubilee Hills / Somajiguda)',
  'Charminar (Old City / Bahadurpura / Chandrayangutta)',
  'Secunderabad (Marredpally / Begumpet / Parade Grounds)',
  'Kukatpally (KPHB Colony / Nizampet / Miyapur)',
  'LB Nagar (Dilsukhnagar / Saroornagar / Nagole)',
];

export const HYDERABAD_ZONE_COORDS: Record<
  string,
  { lat: number; lng: number; defaultAddress: string }
> = {
  'Serilingampally (Hitec City / Gachibowli / Madhapur)': {
    lat: 17.4401,
    lng: 78.3489,
    defaultAddress: 'Gachibowli Outer Ring Road Junction, Serilingampally, Hyderabad',
  },
  'Khairatabad (Banjara Hills / Jubilee Hills / Somajiguda)': {
    lat: 17.4156,
    lng: 78.4352,
    defaultAddress: 'Road No. 12, Banjara Hills, Khairatabad, Hyderabad',
  },
  'Charminar (Old City / Bahadurpura / Chandrayangutta)': {
    lat: 17.3616,
    lng: 78.4747,
    defaultAddress: 'High Court Road, Charminar Precinct, Hyderabad',
  },
  'Secunderabad (Marredpally / Begumpet / Parade Grounds)': {
    lat: 17.4399,
    lng: 78.4983,
    defaultAddress: 'Sardar Patel Road, Parade Grounds, Secunderabad, Hyderabad',
  },
  'Kukatpally (KPHB Colony / Nizampet / Miyapur)': {
    lat: 17.4938,
    lng: 78.3995,
    defaultAddress: 'Road No. 1, KPHB Phase 7, Kukatpally, Hyderabad',
  },
  'LB Nagar (Dilsukhnagar / Saroornagar / Nagole)': {
    lat: 17.3457,
    lng: 78.5522,
    defaultAddress: 'Inner Ring Road Junction, LB Nagar, Hyderabad',
  },
};

export function findNearestHyderabadZone(lat: number, lng: number): string {
  let nearestZone = HYDERABAD_ZONES[0];
  let minDistanceSq = Infinity;

  for (const zone of HYDERABAD_ZONES) {
    const coords = HYDERABAD_ZONE_COORDS[zone];
    if (!coords) continue;
    const dLat = lat - coords.lat;
    const dLng = (lng - coords.lng) * Math.cos((lat * Math.PI) / 180);
    const distSq = dLat * dLat + dLng * dLng;
    if (distSq < minDistanceSq) {
      minDistanceSq = distSq;
      nearestZone = zone;
    }
  }

  return nearestZone;
}

export const INITIAL_COMPLAINTS: Complaint[] = [
  {
    id: 'HYD-2026-1042',
    title: 'Severe Asphalt Cavity & Pothole on Main Corridor',
    category: 'pothole_roads',
    description: 'Deep road crater in the middle lane near KPHB 7th Phase intersection causing vehicles and two-wheelers to swerve abruptly into oncoming traffic.',
    aiSummary: 'Major roadway depression measuring approx 1.2m diameter in active vehicular lane; elevated collision risk for two-wheelers during peak traffic.',
    multilingualSummaries: {
      en: 'Major roadway depression measuring approx 1.2m diameter in active vehicular lane; elevated collision risk for two-wheelers during peak traffic.',
      hi: 'सड़क के मुख्य लेन में लगभग 1.2 मीटर गहरा गड्ढा है, जिससे दोपहिया वाहनों के फिसलने और दुर्घटना का भारी खतरा है।',
      te: 'ప్రధాన రహదారిపై సుమారు 1.2 మీటర్ల లోతైన గుంత ఏర్పడింది, దీనివల్ల ద్విచక్ర వాహనదారులకు ప్రమాదాలు జరిగే అవకాశం ఉంది.',
    },
    imageUrl: '/src/assets/images/demo_pothole_road_1794385311400.jpg',
    location: {
      lat: 17.4938,
      lng: 78.3995,
      address: 'Road No. 1, KPHB Phase 7, Kukatpally, Hyderabad, Telangana 500072',
      wardZone: 'Kukatpally (KPHB Colony / Nizampet / Miyapur)',
      landmark: 'Near Forum Mall Flyover Descent',
    },
    aiAnalysis: {
      category: 'pothole_roads',
      categoryLabel: 'Potholes & Damaged Roads',
      confidence: 0.96,
      visualObservations: [
        'Water-filled asphalt depression with fractured road surface',
        'Aggregate gravel exposed across ~1.2m width',
        'Visible proximity to active two-wheeler and auto-rickshaw traffic',
      ],
      detectedHazards: ['Loss of vehicle balance', 'Skid hazard under wet asphalt conditions', 'Sudden lane merging risk'],
      suggestedDepartment: 'GHMC Engineering & Maintenance Wing',
      estimatedRepairEffort: 'Cold-mix asphalt patch + roller compaction (2-4 hours)',
      suggestedSeverity: 'High',
      summary: 'High priority road surface defect requiring immediate patching to prevent transit accidents.',
    },
    priorityScore: {
      level: 'High',
      score: 82,
      factors: {
        severityScore: 80,
        severityWeight: 0.30,
        severityBasis: 'Severe road crater (~1.2m diameter) with fractured asphalt in active lane.',
        publicSafetyScore: 88,
        publicSafetyWeight: 0.25,
        hazardNotes: 'High collision risk for two-wheelers and auto-rickshaws swerving into oncoming traffic.',
        peopleAffectedScore: 85,
        peopleAffectedWeight: 0.20,
        peopleAffectedEstimate: 'Arterial transit corridor near Forum Mall flyover (~18,000 daily commuters)',
        hotspotScore: 80,
        hotspotWeight: 0.15,
        repeatedCount: 3,
        hotspotDescription: 'Chronic road damage cluster: 3 open complaints within 500m radius in Kukatpally.',
        evidenceScore: 95,
        evidenceWeight: 0.10,
        evidenceQualityNotes: 'Clear high-resolution photographic evidence showing exposed road aggregate and scale.',
        publicSafetyRisk: 88,
        trafficDisruption: 82,
        affectedRadiusMeters: 450,
        healthSanitationRisk: 20,
      },
      reasoning: 'Computed HIGH Priority (82/100) using 5-axis municipal matrix: Severe road crater (80/100, 30% wt), High collision risk for two-wheelers (88/100, 25% wt), Heavy arterial corridor transit (85/100, 20% wt), and Chronic 500m grievance cluster (80/100, 15% wt). Strong verified photographic evidence (95/100, 10% wt).',
    },
    status: 'In Progress',
    statusHistory: [
      {
        status: 'Submitted',
        timestamp: '2026-11-09T08:30:00Z',
        updatedBy: 'Citizen Deepak Kumar',
        notes: 'Initial photo and complaint submitted via mobile portal.',
      },
      {
        status: 'Under Review',
        timestamp: '2026-11-09T10:15:00Z',
        updatedBy: 'Ward Inspection Officer (Kukatpally)',
        notes: 'Verified severity score 84/100. Dispatched task to road engineering wing.',
      },
      {
        status: 'In Progress',
        timestamp: '2026-11-10T14:00:00Z',
        updatedBy: 'Site Supervisor Ramesh Rao',
        notes: 'Bitumen supply truck scheduled for night patching cycle.',
      },
    ],
    citizenId: 'cit-001',
    citizenName: 'Deepak Kumar',
    citizenPhone: '+91 98490 12345',
    assignedOfficer: {
      name: 'Er. Ramesh Rao',
      department: 'GHMC Engineering Circle 14',
      designation: 'Assistant Executive Engineer',
    },
    createdAt: '2026-11-09T08:30:00Z',
    updatedAt: '2026-11-10T14:00:00Z',
    isSampleData: true,
  },
  {
    id: 'HYD-2026-1043',
    title: 'High-Volume Main Pipeline Leakage Flooding Roadside',
    category: 'water_leakage',
    description: 'Underground potable water supply line burst near Gachibowli junction. Clean water has been overflowing continuously into the stormwater gutter for over 18 hours.',
    aiSummary: 'Pressurized water transmission line rupture causing substantial water loss and ground softening along the pedestrian kerb.',
    multilingualSummaries: {
      en: 'Pressurized water transmission line rupture causing substantial water loss and ground softening along the pedestrian kerb.',
      hi: 'मुख्य पेयजल पाइपलाइन फटने से सड़क पर भारी जलभराव हो रहा है तथा हजारों लीटर पीने का पानी व्यर्थ बह रहा है।',
      te: 'ప్రధాన తాగునీటి పైపులైన్ పగిలిపోవడంతో పెద్ద ఎత్తున నీరు రోడ్డుపైకి ప్రవహిస్తోంది, వెంటనే మరమ్మతులు చేపట్టాలి.',
    },
    imageUrl: '/src/assets/images/demo_water_pipeline_1794385310719.jpg',
    location: {
      lat: 17.4401,
      lng: 78.3489,
      address: 'Old Mumbai Highway, Near Bio-Diversity Park, Gachibowli, Hyderabad, Telangana 500081',
      wardZone: 'Serilingampally (Hitec City / Gachibowli / Madhapur)',
      landmark: 'Opposite Biodiversity Complex Gate 2',
    },
    aiAnalysis: {
      category: 'water_leakage',
      categoryLabel: 'Water Pipeline Leakage',
      confidence: 0.94,
      visualObservations: [
        'Vigorous freshwater flow bubbling from broken subterranean pipe joint',
        'Water pooling over 35m curb distance',
        'Pedestrians forced onto roadway due to submerged sidewalk',
      ],
      detectedHazards: ['Sub-base road erosion', 'Massive clean water wastage', 'Slip hazard for elderly pedestrians'],
      suggestedDepartment: 'HMWS&SB (Hyderabad Water Board)',
      estimatedRepairEffort: 'Valve isolation + pipe clamp replacement (4-6 hours)',
      suggestedSeverity: 'Critical',
      summary: 'Critical potable water resource loss with active structural erosion to the road berm.',
    },
    priorityScore: {
      level: 'Critical',
      score: 92,
      factors: {
        publicSafetyRisk: 75,
        trafficDisruption: 85,
        affectedRadiusMeters: 600,
        healthSanitationRisk: 40,
      },
      reasoning: 'Critical municipal drinking water loss adjacent to high-speed IT corridor transit artery.',
    },
    status: 'Under Review',
    statusHistory: [
      {
        status: 'Submitted',
        timestamp: '2026-11-10T06:45:00Z',
        updatedBy: 'Citizen P. Sravanthi',
        notes: 'Reported through citizen portal with geo-location coordinates.',
      },
      {
        status: 'Under Review',
        timestamp: '2026-11-10T07:30:00Z',
        updatedBy: 'HMWS&SB Control Room',
        notes: 'Zonal maintenance team alerted for feeder line valve throttling.',
      },
    ],
    citizenId: 'cit-002',
    citizenName: 'P. Sravanthi',
    citizenPhone: '+91 97001 88765',
    assignedOfficer: {
      name: 'V. Venkatesh',
      department: 'HMWS&SB Division IX',
      designation: 'Sub-Divisional Inspector',
    },
    createdAt: '2026-11-10T06:45:00Z',
    updatedAt: '2026-11-10T07:30:00Z',
    isSampleData: true,
  },
  {
    id: 'HYD-2026-1044',
    title: 'Commercial Solid Waste Spillage & Overflowing Dumpster',
    category: 'garbage_sanitation',
    description: 'Community garbage vat overflowing onto the sidewalk and roadway at Banjara Hills Road No 12. Stray dogs and foul smell causing distress to local residents and shoppers.',
    aiSummary: 'Uncontained solid municipal waste exceeding bin containment volume by ~200%; biohazard and pest vector buildup.',
    multilingualSummaries: {
      en: 'Uncontained solid municipal waste exceeding bin containment volume by ~200%; biohazard and pest vector buildup.',
      hi: 'सड़क किनारे कूड़ेदान से भारी मात्रा में कचरा बाहर फैल गया है, जिससे बदबू और संक्रामक बीमारियों का खतरा बढ़ गया है।',
      te: 'చెత్త కుండీ పూర్తిగా నిండిపోయి రోడ్డుపై వ్యర్థాలు చెల్లాచెదురుగా పడి ఉన్నాయి, తీవ్ర దుర్వాసన వస్తోంది.',
    },
    imageUrl: '/src/assets/images/demo_garbage_sanitation_1794385311140.jpg',
    location: {
      lat: 17.4156,
      lng: 78.4352,
      address: 'Road No. 12, Banjara Hills, Hyderabad, Telangana 500034',
      wardZone: 'Khairatabad (Banjara Hills / Jubilee Hills / Somajiguda)',
      landmark: 'Near Cancer Hospital Crossroad',
    },
    aiAnalysis: {
      category: 'garbage_sanitation',
      categoryLabel: 'Overflowing Garbage & Sanitation',
      confidence: 0.98,
      visualObservations: [
        'Metal dumpster overfilled with domestic and commercial organic packaging',
        'Plastic refuse scattered over 15-meter pavement radius',
        'Obstructed pedestrian pathway',
      ],
      detectedHazards: ['Bacterial infection vector', 'Blocked storm drains in rainfall', 'Stray animal accumulation'],
      suggestedDepartment: 'GHMC Solid Waste Management (SWM)',
      estimatedRepairEffort: 'Mechanical compactor truck pickup + lime powder disinfection (1 hour)',
      suggestedSeverity: 'Medium',
      summary: 'Public health and sanitation issue requiring scheduled dumper placer truck routing.',
    },
    priorityScore: {
      level: 'High',
      score: 62,
      factors: {
        severityScore: 55,
        severityWeight: 0.30,
        severityBasis: 'Uncontained solid municipal waste exceeding dumpster capacity by ~200%.',
        publicSafetyScore: 65,
        publicSafetyWeight: 0.25,
        hazardNotes: 'Bacterial pathogen dispersion and animal accumulation in pedestrian corridor.',
        peopleAffectedScore: 75,
        peopleAffectedWeight: 0.20,
        peopleAffectedEstimate: 'Hospital approach corridor near Cancer Hospital (~6,500 daily footfall)',
        hotspotScore: 55,
        hotspotWeight: 0.15,
        repeatedCount: 1,
        hotspotDescription: '1 adjacent waste complaint previously recorded in Banjara Hills sector.',
        evidenceScore: 90,
        evidenceWeight: 0.10,
        evidenceQualityNotes: 'Clear daytime photograph showing overflowing vat and pavement spill.',
        publicSafetyRisk: 65,
        trafficDisruption: 40,
        affectedRadiusMeters: 300,
        healthSanitationRisk: 88,
      },
      reasoning: 'Algorithmic assessment computed Medium priority (62/100). Overridden to High priority by administrator due to proximity to cancer hospital outpatient entrance.',
      override: {
        overridden: true,
        originalPriority: 'Medium',
        originalScore: 62,
        newPriority: 'High',
        reason: 'Directly adjacent to cancer hospital pedestrian entrance; elevated biohazard risk for immunocompromised patients.',
        overriddenBy: 'Deepak Kumar (GHMC Central Admin)',
        overriddenAt: '2026-11-10T12:00:00Z',
      },
    },
    priorityOverride: {
      overridden: true,
      originalPriority: 'Medium',
      originalScore: 62,
      newPriority: 'High',
      reason: 'Directly adjacent to cancer hospital pedestrian entrance; elevated biohazard risk for immunocompromised patients.',
      overriddenBy: 'Deepak Kumar (GHMC Central Admin)',
      overriddenAt: '2026-11-10T12:00:00Z',
    },
    status: 'Submitted',
    statusHistory: [
      {
        status: 'Submitted',
        timestamp: '2026-11-10T11:20:00Z',
        updatedBy: 'Citizen Md. Farooq',
        notes: 'Uploaded photo showing waste spill.',
      },
    ],
    citizenId: 'cit-003',
    citizenName: 'Md. Farooq',
    citizenPhone: '+91 94400 33211',
    createdAt: '2026-11-10T11:20:00Z',
    updatedAt: '2026-11-10T11:20:00Z',
    isSampleData: true,
  },
  {
    id: 'HYD-2026-1045',
    title: 'Damaged Electric Lamp Post with Exposed Underground Wiring',
    category: 'broken_streetlights',
    description: 'Heavy metal lighting pole tilted severely at a 45-degree angle with ripped electrical junction and bare copper wiring exposed at ground level near school crossing.',
    aiSummary: 'Structurally compromised utility pole leaning over sidewalk with live wiring exposed at pedestrian height; immediate electrocution hazard.',
    multilingualSummaries: {
      en: 'Structurally compromised utility pole leaning over sidewalk with live wiring exposed at pedestrian height; immediate electrocution hazard.',
      hi: 'बिजली का खंभा झुक गया है और खुले नंगे तार जमीन पर फैले हैं, तुरंत बिजली बंद कर खंभा ठीक करने की आवश्यकता है।',
      te: 'విద్యుత్ స్తంభం ఒరిగిపోయి ఓపెన్ వైర్లు బయటపడ్డాయి. విద్యుత్ షాక్ ప్రమాదం ఉంది, అత్యవసరంగా సరిచేయాలి.',
    },
    imageUrl: '/src/assets/images/demo_broken_streetlight_1794385313041.jpg',
    location: {
      lat: 17.3616,
      lng: 78.4747,
      address: 'Near Charminar Pedestrian Precinct, High Court Road, Hyderabad, Telangana 500002',
      wardZone: 'Charminar (Old City / Bahadurpura / Chandrayangutta)',
      landmark: 'Near Govt Junior College Entrance',
    },
    aiAnalysis: {
      category: 'broken_streetlights',
      categoryLabel: 'Broken Streetlights & Electrical',
      confidence: 0.99,
      visualObservations: [
        'Base metal housing fractured with high-tension wiring bundle protruding',
        'Pole tilted dangerously toward roadway',
        'Pedestrian pathway directly obstructed',
      ],
      detectedHazards: ['Severe electrocution hazard', 'Catastrophic pole collapse on passing autos', 'Nighttime total blackout on crossing'],
      suggestedDepartment: 'TSSPDCL & GHMC Electrical Wing',
      estimatedRepairEffort: 'Emergency power cutoff + crane pole replacement (2-3 hours)',
      suggestedSeverity: 'Critical',
      summary: 'Emergency electrical hazard endangering pedestrian and vehicular life.',
    },
    priorityScore: {
      level: 'Critical',
      score: 96,
      factors: {
        publicSafetyRisk: 99,
        trafficDisruption: 78,
        affectedRadiusMeters: 500,
        healthSanitationRisk: 10,
      },
      reasoning: 'Proximity to educational institution with exposed power cables and structural collapse threat.',
    },
    status: 'In Progress',
    statusHistory: [
      {
        status: 'Submitted',
        timestamp: '2026-11-08T16:00:00Z',
        updatedBy: 'Citizen Fatima Begum',
        notes: 'Urgent alert flagged on portal.',
      },
      {
        status: 'Under Review',
        timestamp: '2026-11-08T16:20:00Z',
        updatedBy: 'GHMC Central Command',
        notes: 'Priority score 96: Expedited as Critical Code Red.',
      },
      {
        status: 'In Progress',
        timestamp: '2026-11-08T17:10:00Z',
        updatedBy: 'TSSPDCL Field Crew #4',
        notes: 'Feeder breaker isolated. Replacement pole dispatched.',
      },
    ],
    citizenId: 'cit-004',
    citizenName: 'Fatima Begum',
    citizenPhone: '+91 93910 55432',
    assignedOfficer: {
      name: 'K. Srinivasan',
      department: 'TSSPDCL South Circle',
      designation: 'Divisional Electrical Engineer',
    },
    createdAt: '2026-11-08T16:00:00Z',
    updatedAt: '2026-11-08T17:10:00Z',
    isSampleData: true,
  },
  {
    id: 'HYD-2026-1046',
    title: 'Choked Stormwater Sump Causing Sewage Inundation',
    category: 'blocked_drainage',
    description: 'Stormwater drain grate completely clogged with silt, construction debris and plastic. Black foul-smelling wastewater backing up into residential lane during rains.',
    aiSummary: 'Drainage culvert blockage leading to septic backflow and standing water stagnation in residential cul-de-sac.',
    multilingualSummaries: {
      en: 'Drainage culvert blockage leading to septic backflow and standing water stagnation in residential cul-de-sac.',
      hi: 'सीवेज ड्रेन पूरी तरह जाम हो गई है, जिससे बदबूदार पानी घरों के आगे जमा हो रहा है और मच्छरों का प्रकोप बढ़ गया है।',
      te: 'డ్రైనేజీ కాలువ పూడికతో మూసుకుపోయింది, మురుగునీరు రోడ్డుపై నిలిచి తీవ్ర దోమల బెడద మరియు అనారోగ్యం కలుగుతోంది.',
    },
    imageUrl: '/src/assets/images/demo_water_pipeline_1794385310719.jpg',
    location: {
      lat: 17.4411,
      lng: 78.4983,
      address: 'West Marredpally Main Road, Secunderabad, Telangana 500026',
      wardZone: 'Secunderabad (Marredpally / Begumpet / Parade Grounds)',
      landmark: 'Near Gandhi Park North Gate',
    },
    aiAnalysis: {
      category: 'blocked_drainage',
      categoryLabel: 'Blocked Drainage & Manholes',
      confidence: 0.91,
      visualObservations: [
        'Cast iron catch-basin grate buried under silt and construction rubble',
        'Standing blackwater pool extending across lane width',
        'Mosquito larva and scum layer visible',
      ],
      detectedHazards: ['Dengue/malaria vector breeding', 'Foul odor ingress into residences', 'Underground sewer surcharge'],
      suggestedDepartment: 'GHMC Sewerage & Stormwater Drainage',
      estimatedRepairEffort: 'Suction jetting machine de-silting (2 hours)',
      suggestedSeverity: 'High',
      summary: 'Sanitary hazard threatening public health in high-density residential zone.',
    },
    priorityScore: {
      level: 'High',
      score: 79,
      factors: {
        publicSafetyRisk: 68,
        trafficDisruption: 65,
        affectedRadiusMeters: 350,
        healthSanitationRisk: 95,
      },
      reasoning: 'Standing stagnant wastewater creates immediate dengue mosquito vector risk.',
    },
    status: 'Resolved',
    statusHistory: [
      {
        status: 'Submitted',
        timestamp: '2026-11-06T09:10:00Z',
        updatedBy: 'Citizen K. Anand',
        notes: 'Complaint submitted with photo.',
      },
      {
        status: 'Under Review',
        timestamp: '2026-11-06T11:00:00Z',
        updatedBy: 'Secunderabad Zonal Engineer',
        notes: 'Inspection confirmed drain choking.',
      },
      {
        status: 'In Progress',
        timestamp: '2026-11-07T08:30:00Z',
        updatedBy: 'Drainage De-silting Unit #2',
        notes: 'Hydro-jetting unit deployed.',
      },
      {
        status: 'Resolved',
        timestamp: '2026-11-07T16:00:00Z',
        updatedBy: 'Secunderabad Zonal Engineer',
        notes: 'De-silted 45m line, grate cleared, bleaching powder spread. Citizen verified resolution.',
      },
    ],
    citizenId: 'cit-005',
    citizenName: 'K. Anand',
    citizenPhone: '+91 99890 44321',
    assignedOfficer: {
      name: 'Er. S. Chandrasekhar',
      department: 'GHMC Secunderabad Drainage Division',
      designation: 'Executive Engineer',
    },
    createdAt: '2026-11-06T09:10:00Z',
    updatedAt: '2026-11-07T16:00:00Z',
    isSampleData: true,
  },
];

export const DEMO_USERS = {
  citizen: {
    id: 'cit-001',
    name: 'Deepak Kumar',
    email: 'deepakkumarm077@gmail.com',
    phone: '+91 98490 12345',
    role: 'citizen' as const,
    wardZone: 'Kukatpally (KPHB Colony / Nizampet / Miyapur)',
  },
  admin: {
    id: 'adm-001',
    name: 'Officer Rajesh Varma',
    email: 'admin.ghmc@telangana.gov.in',
    phone: '+91 40 2322 5397',
    role: 'admin' as const,
    wardZone: 'Greater Hyderabad Municipal Corporation (All Zones)',
    department: 'GHMC Central Civic Monitoring & Dispatch Cell',
  },
};
